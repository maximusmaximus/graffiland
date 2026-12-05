/**
 * Standards-compliant W3C Web Push service (RFC 8292 VAPID ES256 + RFC 8291 aes128gcm)
 * implemented using the native Web Crypto API (`crypto.subtle`) with zero external dependencies.
 * Runs identically on Cloudflare Workers (D1) and Node.js (Express/SQLite).
 */

const TEXT_ENCODER = new TextEncoder();
const VAPID_CONFIG_ID = 'vapid_v1';
const DEFAULT_VAPID_SUBJECT = 'mailto:notifications@spray.land';
const MAX_PUSH_PAYLOAD_BYTES = 3400;

export function base64UrlEncode(input) {
  const bytes =
    input instanceof Uint8Array
      ? input
      : input instanceof ArrayBuffer
        ? new Uint8Array(input)
        : typeof input === 'string'
          ? TEXT_ENCODER.encode(input)
          : new Uint8Array(input);
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) {
    binary += String.fromCharCode(bytes[i]);
  }
  const b64 =
    typeof btoa === 'function' ? btoa(binary) : Buffer.from(bytes).toString('base64');
  return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

export function base64UrlDecode(str) {
  const clean = String(str || '').trim().replace(/-/g, '+').replace(/_/g, '/');
  const padded = clean + '='.repeat((4 - (clean.length % 4)) % 4);
  if (typeof atob === 'function') {
    const bin = atob(padded);
    const out = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i += 1) {
      out[i] = bin.charCodeAt(i);
    }
    return out;
  }
  return new Uint8Array(Buffer.from(padded, 'base64'));
}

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

function isPrivateOrLocalHostname(hostname) {
  const h = String(hostname || '').trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!h) return true;
  if (h === 'localhost' || h.endsWith('.localhost') || h.endsWith('.local') || h.endsWith('.internal')) {
    return true;
  }
  if (
    h.includes(':') &&
    (h === '::1' ||
      h === '0:0:0:0:0:0:0:1' ||
      h.startsWith('fc') ||
      h.startsWith('fd') ||
      h.startsWith('fe80:'))
  ) {
    return true;
  }
  const ipv4 = h.match(/^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/);
  if (ipv4) {
    const [a, b] = [Number(ipv4[1]), Number(ipv4[2])];
    if (a === 10 || a === 127 || a === 0) return true;
    if (a === 169 && b === 254) return true;
    if (a === 172 && b >= 16 && b <= 31) return true;
    if (a === 192 && b === 168) return true;
    if (a === 100 && b >= 64 && b <= 127) return true;
  }
  return false;
}

export function validatePushEndpointUrl(rawEndpoint, { allowInsecureForTests = false } = {}) {
  const str = String(rawEndpoint || '').trim();
  if (!str || str.length > 2048) return null;
  let parsed;
  try {
    parsed = new URL(str);
  } catch {
    return null;
  }
  if (allowInsecureForTests && (parsed.protocol === 'http:' || parsed.protocol === 'https:')) {
    return parsed.href;
  }
  if (parsed.protocol !== 'https:') return null;
  if (parsed.username || parsed.password) return null;
  if (isPrivateOrLocalHostname(parsed.hostname)) return null;
  return parsed.href;
}

async function ensureWebPushTables(db) {
  await db
    .run(
      `CREATE TABLE IF NOT EXISTS web_push_config (
        id TEXT PRIMARY KEY,
        public_key TEXT NOT NULL,
        private_jwk TEXT NOT NULL,
        subject TEXT NOT NULL DEFAULT 'mailto:notifications@spray.land',
        updated_at TEXT NOT NULL
      )`
    )
    .catch(() => {});
  await db
    .run(
      `CREATE TABLE IF NOT EXISTS user_push_subscriptions (
        id TEXT PRIMARY KEY,
        user_sub TEXT NOT NULL,
        endpoint TEXT NOT NULL UNIQUE,
        p256dh TEXT NOT NULL,
        auth TEXT NOT NULL,
        user_agent TEXT NOT NULL DEFAULT '',
        platform TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL,
        last_pushed_at TEXT NOT NULL DEFAULT '',
        fail_count INTEGER NOT NULL DEFAULT 0
      )`
    )
    .catch(() => {});
}

function parseVapidFromEnv(env = null) {
  const pubRaw = String(env?.VAPID_PUBLIC_KEY || '').trim();
  const privRaw = String(env?.VAPID_PRIVATE_KEY || '').trim();
  if (!pubRaw || !privRaw) return null;

  const subject = String(env?.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT).trim() || DEFAULT_VAPID_SUBJECT;
  try {
    let privateJwk = null;
    if (privRaw.startsWith('{')) {
      privateJwk = JSON.parse(privRaw);
    } else {
      const pubBytes = base64UrlDecode(pubRaw);
      if (pubBytes.length !== 65 || pubBytes[0] !== 0x04) return null;
      const x = base64UrlEncode(pubBytes.slice(1, 33));
      const y = base64UrlEncode(pubBytes.slice(33, 65));
      privateJwk = {
        kty: 'EC',
        crv: 'P-256',
        x,
        y,
        d: privRaw,
        ext: true
      };
    }
    if (!privateJwk?.x || !privateJwk?.y || !privateJwk?.d) return null;
    return {
      publicKey: pubRaw,
      privateJwk,
      subject
    };
  } catch {
    return null;
  }
}

export async function generateVapidKeyPair(subject = DEFAULT_VAPID_SUBJECT) {
  const kp = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDSA', namedCurve: 'P-256' },
    true,
    ['sign', 'verify']
  );
  const privateJwk = await globalThis.crypto.subtle.exportKey('jwk', kp.privateKey);
  const xBytes = base64UrlDecode(privateJwk.x);
  const yBytes = base64UrlDecode(privateJwk.y);
  const uncompressedPub = concatBytes(Uint8Array.of(0x04), xBytes, yBytes);
  return {
    publicKey: base64UrlEncode(uncompressedPub),
    privateJwk: {
      kty: 'EC',
      crv: 'P-256',
      x: privateJwk.x,
      y: privateJwk.y,
      d: privateJwk.d,
      ext: true
    },
    subject: String(subject || DEFAULT_VAPID_SUBJECT).trim() || DEFAULT_VAPID_SUBJECT
  };
}

/**
 * Returns the active P-256 VAPID keypair from environment secrets when configured,
 * or lazily auto-generates and persists a single keypair in D1/SQLite (`web_push_config`)
 * so W3C Web Push works out of the box across every environment.
 */
export async function getOrCreateVapidKeys(db, env = null) {
  const fromEnv = parseVapidFromEnv(env);
  if (fromEnv) return fromEnv;

  const subject = String(env?.VAPID_SUBJECT || DEFAULT_VAPID_SUBJECT).trim() || DEFAULT_VAPID_SUBJECT;
  const readExisting = async () =>
    db
      .get('SELECT public_key, private_jwk, subject FROM web_push_config WHERE id = ?', [
        VAPID_CONFIG_ID
      ])
      .catch(() => null);

  let row = await readExisting();
  if (!row) {
    await ensureWebPushTables(db);
    row = await readExisting();
  }
  if (row?.public_key && row?.private_jwk) {
    try {
      return {
        publicKey: String(row.public_key),
        privateJwk: JSON.parse(row.private_jwk),
        subject: String(row.subject || subject)
      };
    } catch {
      // fall through and regenerate
    }
  }

  const generated = await generateVapidKeyPair(subject);
  const now = new Date().toISOString();
  await db
    .run(
      `INSERT OR IGNORE INTO web_push_config (id, public_key, private_jwk, subject, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [VAPID_CONFIG_ID, generated.publicKey, JSON.stringify(generated.privateJwk), generated.subject, now]
    )
    .catch(() => {});

  // Re-read in case a concurrent isolate inserted first
  const converged = await readExisting();
  if (converged?.public_key && converged?.private_jwk) {
    try {
      return {
        publicKey: String(converged.public_key),
        privateJwk: JSON.parse(converged.private_jwk),
        subject: String(converged.subject || subject)
      };
    } catch {
      // return generated
    }
  }
  return generated;
}

/**
 * Builds an RFC 8292 VAPID Authorization header (`vapid t=<ES256-JWT>, k=<publicKey>`).
 */
export async function buildVapidAuthHeader({
  endpoint,
  publicKey,
  privateJwk,
  subject = DEFAULT_VAPID_SUBJECT,
  ttlSeconds = 12 * 3600
}) {
  const aud = new URL(endpoint).origin;
  const exp = Math.floor(Date.now() / 1000) + Math.max(60, Math.min(24 * 3600, Number(ttlSeconds) || 43200));
  const headerB64 = base64UrlEncode(JSON.stringify({ typ: 'JWT', alg: 'ES256' }));
  const claimsB64 = base64UrlEncode(JSON.stringify({ aud, exp, sub: subject }));
  const signingInput = `${headerB64}.${claimsB64}`;

  const key = await globalThis.crypto.subtle.importKey(
    'jwk',
    { ...privateJwk, key_ops: ['sign'], ext: true },
    { name: 'ECDSA', namedCurve: 'P-256' },
    false,
    ['sign']
  );
  const sigBuf = await globalThis.crypto.subtle.sign(
    { name: 'ECDSA', hash: 'SHA-256' },
    key,
    TEXT_ENCODER.encode(signingInput)
  );
  const jwt = `${signingInput}.${base64UrlEncode(new Uint8Array(sigBuf))}`;
  return {
    authorization: `vapid t=${jwt}, k=${publicKey}`,
    jwt
  };
}

/**
 * Encrypts a UTF-8 JSON notification payload according to RFC 8291 (`aes128gcm` content coding)
 * so Chrome FCM, Firefox Autopush, and Apple Web Push (Safari/iOS PWA) natively decrypt it.
 */
export async function encryptWebPushPayload({ payload, p256dh, auth }) {
  const uaPubRaw = base64UrlDecode(p256dh);
  const authSecret = base64UrlDecode(auth);
  if (uaPubRaw.length !== 65 || uaPubRaw[0] !== 0x04) {
    throw new Error('Invalid subscription p256dh public key');
  }
  if (authSecret.length !== 16) {
    throw new Error('Invalid subscription auth secret');
  }

  const payloadBytes =
    payload instanceof Uint8Array
      ? payload
      : TEXT_ENCODER.encode(typeof payload === 'string' ? payload : JSON.stringify(payload || {}));
  if (payloadBytes.length > MAX_PUSH_PAYLOAD_BYTES) {
    throw new Error('Web Push payload exceeds safe limit');
  }

  const salt = new Uint8Array(16);
  globalThis.crypto.getRandomValues(salt);

  const asKeyPair = await globalThis.crypto.subtle.generateKey(
    { name: 'ECDH', namedCurve: 'P-256' },
    true,
    ['deriveBits']
  );
  const asPubRaw = new Uint8Array(
    await globalThis.crypto.subtle.exportKey('raw', asKeyPair.publicKey)
  );
  const uaPubKey = await globalThis.crypto.subtle.importKey(
    'raw',
    uaPubRaw,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    []
  );
  const ecdhSecret = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'ECDH', public: uaPubKey },
      asKeyPair.privateKey,
      256
    )
  );

  // RFC 8291 Section 3.3: IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, L=32)
  const keyInfo = concatBytes(TEXT_ENCODER.encode('WebPush: info\0'), uaPubRaw, asPubRaw);
  const ecdhHkdfKey = await globalThis.crypto.subtle.importKey(
    'raw',
    ecdhSecret,
    'HKDF',
    false,
    ['deriveBits']
  );
  const ikm = new Uint8Array(
    await globalThis.crypto.subtle.deriveBits(
      { name: 'HKDF', hash: 'SHA-256', salt: authSecret, info: keyInfo },
      ecdhHkdfKey,
      256
    )
  );

  // RFC 8291 Section 3.4 / RFC 8188: CEK (16 bytes) + NONCE (12 bytes)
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
    ['encrypt']
  );

  // RFC 8188 single final record: plaintext || 0x02 delimiter
  const paddedPlaintext = concatBytes(payloadBytes, Uint8Array.of(0x02));
  const ciphertext = new Uint8Array(
    await globalThis.crypto.subtle.encrypt(
      { name: 'AES-GCM', iv: nonce, tagLength: 128 },
      cekKey,
      paddedPlaintext
    )
  );

  // RFC 8188 header: salt(16) || rs(uint32be = 4096) || idlen(1 = 65) || keyid(asPubRaw[65])
  const rsBytes = new Uint8Array(4);
  new DataView(rsBytes.buffer).setUint32(0, 4096, false);
  const header = concatBytes(salt, rsBytes, Uint8Array.of(asPubRaw.length), asPubRaw);

  return {
    body: concatBytes(header, ciphertext),
    salt,
    serverPublicKey: asPubRaw
  };
}

/**
 * Resolves the deep-link URL and clean browser notification payload for any SPRAY.LAND bell alert.
 */
export function buildBrowserNotificationPayload(notification, publicOrigin = 'https://spray.land') {
  const origin = String(publicOrigin || 'https://spray.land').replace(/\/+$/, '');
  const meta = notification?.meta && typeof notification.meta === 'object' ? notification.meta : {};
  const parcelId = String(notification?.parcelId || meta?.parcelId || '').trim();
  const sculptureId = String(notification?.sculptureId || meta?.sculptureId || '').trim();
  const actionType = String(notification?.actionType || '').trim();

  let targetPath = '/?openNotifications=1';
  if (actionType === 'open_sculpture' && sculptureId) {
    targetPath = `/?sculpture=${encodeURIComponent(sculptureId)}`;
  } else if (actionType === 'open_land_chat' && parcelId) {
    targetPath = `/?parcel=${encodeURIComponent(parcelId)}&chat=1`;
  } else if (
    (actionType === 'open_land' ||
      actionType === 'open_land_manage' ||
      actionType === 'open_land_approval' ||
      actionType === 'open_governance_proposal' ||
      actionType === 'open_governance_land') &&
    parcelId
  ) {
    targetPath = `/?parcel=${encodeURIComponent(parcelId)}`;
  } else if (meta?.sculptureUrl && String(meta.sculptureUrl).startsWith('?')) {
    targetPath = `/${meta.sculptureUrl}`;
  } else if (meta?.parcelUrl && String(meta.parcelUrl).startsWith('?')) {
    targetPath = `/${meta.parcelUrl}`;
  } else if (sculptureId) {
    targetPath = `/?sculpture=${encodeURIComponent(sculptureId)}`;
  } else if (parcelId) {
    targetPath = `/?parcel=${encodeURIComponent(parcelId)}`;
  }

  return {
    id: String(notification?.id || ''),
    title: String(notification?.title || 'SPRAY.LAND').slice(0, 120),
    body: String(notification?.message || '').slice(0, 260),
    tag: String(notification?.id || `sprayland-${Date.now()}`),
    icon: `${origin}/icon-512.png`,
    badge: `${origin}/favicon-32.png`,
    url: `${origin}${targetPath}`,
    relativeUrl: targetPath,
    category: String(notification?.category || 'land_activity'),
    severity: String(notification?.severity || 'info'),
    actionType,
    actionLabel: String(notification?.actionLabel || ''),
    parcelId,
    sculptureId,
    meta: {
      requestId: String(meta?.requestId || ''),
      proposalId: String(meta?.proposalId || ''),
      snapshotId: String(meta?.snapshotId || ''),
      landTitle: String(meta?.landTitle || ''),
      parcelUrl: parcelId ? `?parcel=${encodeURIComponent(parcelId)}` : '',
      sculptureUrl: sculptureId ? `?sculpture=${encodeURIComponent(sculptureId)}` : ''
    }
  };
}

export async function upsertPushSubscription(
  db,
  userSub,
  subscription = {},
  { userAgent = '', platform = '', allowInsecureForTests = false } = {}
) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) throw new Error('Authenticated user required');

  const endpoint = validatePushEndpointUrl(subscription?.endpoint, { allowInsecureForTests });
  if (!endpoint) throw new Error('Valid HTTPS push subscription endpoint is required');

  const p256dh = String(subscription?.keys?.p256dh || '').trim();
  const auth = String(subscription?.keys?.auth || '').trim();
  const p256dhBytes = base64UrlDecode(p256dh);
  const authBytes = base64UrlDecode(auth);
  if (p256dhBytes.length !== 65 || p256dhBytes[0] !== 0x04) {
    throw new Error('Invalid push subscription p256dh key');
  }
  if (authBytes.length !== 16) {
    throw new Error('Invalid push subscription auth secret');
  }

  await ensureWebPushTables(db);
  const id = globalThis.crypto.randomUUID();
  const now = new Date().toISOString();
  const cleanUa = String(userAgent || '').trim().slice(0, 240);
  const cleanPlatform = String(platform || '').trim().slice(0, 64);

  await db.run(
    `INSERT INTO user_push_subscriptions (
      id, user_sub, endpoint, p256dh, auth, user_agent, platform, created_at, updated_at, last_pushed_at, fail_count
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, '', 0)
    ON CONFLICT(endpoint) DO UPDATE SET
      user_sub = excluded.user_sub,
      p256dh = excluded.p256dh,
      auth = excluded.auth,
      user_agent = excluded.user_agent,
      platform = excluded.platform,
      updated_at = excluded.updated_at,
      fail_count = 0`,
    [id, cleanSub, endpoint, p256dh, auth, cleanUa, cleanPlatform, now, now]
  );

  // Keep at most 12 active device subscriptions per user (prune oldest beyond 12)
  await db
    .run(
      `DELETE FROM user_push_subscriptions
       WHERE user_sub = ?
         AND endpoint NOT IN (
           SELECT endpoint FROM user_push_subscriptions
           WHERE user_sub = ?
           ORDER BY updated_at DESC
           LIMIT 12
         )`,
      [cleanSub, cleanSub]
    )
    .catch(() => {});

  const countRow = await db
    .get('SELECT COUNT(*) AS cnt FROM user_push_subscriptions WHERE user_sub = ?', [cleanSub])
    .catch(() => ({ cnt: 1 }));

  return {
    ok: true,
    endpoint,
    subscriptionCount: Number(countRow?.cnt || 0)
  };
}

export async function removePushSubscription(db, userSub, endpoint = '') {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { ok: false, removed: 0, subscriptionCount: 0 };
  const cleanEndpoint = String(endpoint || '').trim();

  if (cleanEndpoint) {
    await db
      .run('DELETE FROM user_push_subscriptions WHERE user_sub = ? AND endpoint = ?', [
        cleanSub,
        cleanEndpoint
      ])
      .catch(() => {});
  } else {
    await db
      .run('DELETE FROM user_push_subscriptions WHERE user_sub = ?', [cleanSub])
      .catch(() => {});
  }

  const countRow = await db
    .get('SELECT COUNT(*) AS cnt FROM user_push_subscriptions WHERE user_sub = ?', [cleanSub])
    .catch(() => ({ cnt: 0 }));

  return {
    ok: true,
    subscriptionCount: Number(countRow?.cnt || 0)
  };
}

export async function listUserPushSubscriptions(db, userSub) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return [];
  const rows = await db
    .all(
      `SELECT id, user_sub, endpoint, p256dh, auth, user_agent, platform, updated_at, fail_count
       FROM user_push_subscriptions
       WHERE user_sub = ?
       ORDER BY updated_at DESC
       LIMIT 12`,
      [cleanSub]
    )
    .catch(() => []);
  return Array.isArray(rows) ? rows : [];
}

/**
 * Encrypts and dispatches a single SPRAY.LAND notification to all of the recipient's active
 * Web Push subscriptions (auto-pruning any 404/410 expired subscriptions).
 */
export async function dispatchWebPushForNotification(
  db,
  notification,
  { env = null, fetchImpl = null, publicOrigin = '', allowInsecureForTests = false } = {}
) {
  if (!notification?.userSub || !notification?.title) {
    return { attempted: 0, delivered: 0, pruned: 0 };
  }
  const subs = await listUserPushSubscriptions(db, notification.userSub);
  if (subs.length === 0) {
    return { attempted: 0, delivered: 0, pruned: 0 };
  }

  const fetchFn = fetchImpl || globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    return { attempted: 0, delivered: 0, pruned: 0 };
  }

  const vapid = await getOrCreateVapidKeys(db, env);
  const resolvedOrigin =
    String(publicOrigin || env?.PUBLIC_URL || 'https://spray.land').replace(/\/+$/, '') ||
    'https://spray.land';
  const payloadObj = buildBrowserNotificationPayload(notification, resolvedOrigin);
  const payloadJson = JSON.stringify(payloadObj);
  const urgency =
    notification.severity === 'action' || notification.severity === 'warning' ? 'high' : 'normal';
  const topic = String(notification.id || '')
    .replace(/[^A-Za-z0-9_-]/g, '')
    .slice(0, 32);

  let delivered = 0;
  let pruned = 0;
  const now = new Date().toISOString();

  await Promise.all(
    subs.map(async (sub) => {
      const safeUrl = validatePushEndpointUrl(sub.endpoint, { allowInsecureForTests });
      if (!safeUrl) {
        await db
          .run('DELETE FROM user_push_subscriptions WHERE id = ?', [sub.id])
          .catch(() => {});
        pruned += 1;
        return;
      }
      try {
        const [{ authorization }, { body }] = await Promise.all([
          buildVapidAuthHeader({
            endpoint: safeUrl,
            publicKey: vapid.publicKey,
            privateJwk: vapid.privateJwk,
            subject: vapid.subject
          }),
          encryptWebPushPayload({
            payload: payloadJson,
            p256dh: sub.p256dh,
            auth: sub.auth
          })
        ]);
        const headers = {
          Authorization: authorization,
          'Content-Encoding': 'aes128gcm',
          'Content-Type': 'application/octet-stream',
          TTL: '86400',
          Urgency: urgency
        };
        if (topic) headers.Topic = topic;

        const res = await fetchFn(safeUrl, {
          method: 'POST',
          headers,
          body
        });
        if (res.status >= 200 && res.status < 300) {
          delivered += 1;
          await db
            .run(
              'UPDATE user_push_subscriptions SET last_pushed_at = ?, fail_count = 0 WHERE id = ?',
              [now, sub.id]
            )
            .catch(() => {});
        } else if (res.status === 404 || res.status === 410) {
          await db
            .run('DELETE FROM user_push_subscriptions WHERE id = ?', [sub.id])
            .catch(() => {});
          pruned += 1;
        } else {
          await db
            .run(
              'UPDATE user_push_subscriptions SET fail_count = COALESCE(fail_count, 0) + 1 WHERE id = ?',
              [sub.id]
            )
            .catch(() => {});
        }
      } catch {
        // Non-fatal network error to push endpoint
      }
    })
  );

  return {
    attempted: subs.length,
    delivered,
    pruned
  };
}
