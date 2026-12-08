/**
 * Server-verified human verification gate for irreversible Land DAO delegation.
 *
 * Combines:
 * 1) Optional Cloudflare Turnstile Siteverify (enforced fail-closed whenever
 *    TURNSTILE_SECRET / TURNSTILE_SECRET_KEY is configured in deployment env).
 * 2) Single-use server-issued multi-attribute visual tile sequence + arithmetic
 *    challenge stored in `dao_activation_challenges` with 5-minute TTL and 5-attempt cap.
 * 3) Lightweight SHA-256 Proof-of-Work stamp (`powPrefix:powNonce`).
 * 4) Explicit irreversible typed phrase (`IRREVERSIBLE` or exact Land display name).
 *
 * Zero Node-only imports — runs identically on Cloudflare Workers (D1) and Node (SQLite).
 */
import { McpServiceError, normalizeParcelId } from './mcp/helpers.mjs';

export const DAO_CAPTCHA_ACTION = 'dao_activate';
export const DAO_CAPTCHA_TTL_MS = 5 * 60 * 1000;
export const DAO_CAPTCHA_MAX_ATTEMPTS = 5;
export const DAO_CAPTCHA_DEFAULT_POW_DIFFICULTY = 3;

const TILE_GLYPHS = Object.freeze([
  { glyph: '🦊', label: 'Fox' },
  { glyph: '🦉', label: 'Owl' },
  { glyph: '🐳', label: 'Whale' },
  { glyph: '🌵', label: 'Cactus' },
  { glyph: '🧭', label: 'Compass' },
  { glyph: '🔑', label: 'Key' },
  { glyph: '💎', label: 'Gem' },
  { glyph: '🚀', label: 'Rocket' },
  { glyph: '🎨', label: 'Palette' },
  { glyph: '🌿', label: 'Leaf' },
  { glyph: '⚡', label: 'Bolt' },
  { glyph: '🪐', label: 'Planet' },
  { glyph: '🦋', label: 'Butterfly' },
  { glyph: '🏛️', label: 'Temple' },
  { glyph: '🌊', label: 'Wave' },
  { glyph: '🔔', label: 'Bell' },
  { glyph: '🎯', label: 'Target' },
  { glyph: '🧩', label: 'Puzzle' }
]);

const TILE_RINGS = Object.freeze([
  { name: 'Teal', hex: '#00f5d4' },
  { name: 'Amber', hex: '#ffd166' },
  { name: 'Sky', hex: '#66a3e0' },
  { name: 'Coral', hex: '#ff6b6b' },
  { name: 'Violet', hex: '#b388ff' },
  { name: 'Lime', hex: '#80ed99' }
]);

const TILE_SHAPES = Object.freeze(['circle', 'hex', 'diamond', 'rounded']);

function getRandomUint32() {
  const buf = new Uint32Array(1);
  crypto.getRandomValues(buf);
  return buf[0];
}

function randomInt(min, maxInclusive) {
  const span = Math.max(1, maxInclusive - min + 1);
  return min + (getRandomUint32() % span);
}

function randomHex(byteLen = 12) {
  const buf = new Uint8Array(byteLen);
  crypto.getRandomValues(buf);
  return Array.from(buf, (b) => b.toString(16).padStart(2, '0')).join('');
}

function shuffleArray(items) {
  const arr = [...items];
  for (let i = arr.length - 1; i > 0; i -= 1) {
    const j = randomInt(0, i);
    const tmp = arr[i];
    arr[i] = arr[j];
    arr[j] = tmp;
  }
  return arr;
}

export async function sha256Hex(input) {
  const data = new TextEncoder().encode(String(input));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function verifyPowStamp(powPrefix, powNonce, difficulty = DAO_CAPTCHA_DEFAULT_POW_DIFFICULTY) {
  const cleanPrefix = String(powPrefix || '').trim();
  const cleanNonce = String(powNonce ?? '').trim();
  const diff = Math.max(0, Math.min(6, Number(difficulty) || 0));
  if (!cleanPrefix || cleanNonce.length === 0 || cleanNonce.length > 64) return false;
  if (diff === 0) return true;
  const hash = await sha256Hex(`${cleanPrefix}:${cleanNonce}`);
  return hash.startsWith('0'.repeat(diff));
}

export async function solvePowStamp(powPrefix, difficulty = DAO_CAPTCHA_DEFAULT_POW_DIFFICULTY, maxIters = 250000) {
  const diff = Math.max(0, Math.min(6, Number(difficulty) || 0));
  const target = '0'.repeat(diff);
  for (let i = 0; i < maxIters; i += 1) {
    const nonce = i.toString(36);
    const hash = await sha256Hex(`${powPrefix}:${nonce}`);
    if (hash.startsWith(target)) return nonce;
  }
  throw new Error('Could not solve Proof-of-Work challenge within iteration budget.');
}

let _checkedChallengeDbs = new WeakSet();

export async function ensureDaoChallengeTable(db) {
  if (!db || _checkedChallengeDbs.has(db)) return;
  try {
    await db.run(
      `CREATE TABLE IF NOT EXISTS dao_activation_challenges (
        id TEXT PRIMARY KEY,
        parcel_id TEXT NOT NULL,
        user_sub TEXT NOT NULL,
        answer_hash TEXT NOT NULL,
        pow_prefix TEXT NOT NULL,
        pow_difficulty INTEGER NOT NULL DEFAULT 3,
        attempts INTEGER NOT NULL DEFAULT 0,
        expires_at TEXT NOT NULL,
        used_at TEXT NOT NULL DEFAULT '',
        created_at TEXT NOT NULL
      )`
    );
    _checkedChallengeDbs.add(db);
  } catch {
    // Allow pre-migrated / mock DBs to proceed
  }
}

function buildArithmeticCheck() {
  const variant = randomInt(0, 2);
  if (variant === 0) {
    const a = randomInt(4, 14);
    const b = randomInt(3, 12);
    const c = randomInt(1, Math.min(9, a + b - 1));
    return { prompt: `(${a} + ${b}) − ${c}`, answer: a + b - c };
  }
  if (variant === 1) {
    const a = randomInt(2, 6);
    const b = randomInt(2, 5);
    const c = randomInt(1, 9);
    return { prompt: `(${a} × ${b}) + ${c}`, answer: a * b + c };
  }
  const a = randomInt(12, 24);
  const b = randomInt(2, 8);
  const c = randomInt(1, 7);
  return { prompt: `${a} − ${b} + ${c}`, answer: a - b + c };
}

export function normalizeConfirmPhrase(raw) {
  return String(raw || '')
    .trim()
    .replace(/\s+/g, ' ')
    .toLowerCase();
}

export function isValidIrreversibleConfirmPhrase(confirmPhrase, landDisplayName = '') {
  const norm = normalizeConfirmPhrase(confirmPhrase);
  if (!norm) return false;
  if (norm === 'irreversible') return true;
  const cleanLand = normalizeConfirmPhrase(landDisplayName);
  if (cleanLand.length >= 2 && norm === cleanLand) return true;
  return false;
}

/**
 * Resolves Cloudflare Turnstile settings from Worker `env` or Node `process.env`.
 */
export function resolveTurnstileConfig(envLike = {}) {
  const siteKey = String(
    envLike?.TURNSTILE_SITE_KEY || envLike?.CF_TURNSTILE_SITE_KEY || ''
  ).trim();
  const secret = String(
    envLike?.TURNSTILE_SECRET || envLike?.TURNSTILE_SECRET_KEY || envLike?.CF_TURNSTILE_SECRET_KEY || ''
  ).trim();
  const hostnames = String(envLike?.TURNSTILE_HOSTNAMES || '')
    .split(',')
    .map((h) => h.trim().toLowerCase())
    .filter(Boolean);
  return {
    siteKey,
    secret,
    hostnames,
    enabled: Boolean(siteKey && secret)
  };
}

/**
 * Canonical server-side Cloudflare Turnstile Siteverify check (fail-closed).
 */
export async function verifyTurnstileToken({
  token = '',
  secret = '',
  remoteIp = '',
  expectedAction = DAO_CAPTCHA_ACTION,
  expectedHostnames = [],
  fetchImpl = globalThis.fetch
} = {}) {
  const cleanSecret = String(secret || '').trim();
  if (!cleanSecret) return { ok: true, skipped: true };
  if (typeof token !== 'string' || token.length === 0 || token.length > 2048) {
    return { ok: false, reason: 'missing_or_invalid_token' };
  }
  const body = new URLSearchParams({
    secret: cleanSecret,
    response: token
  });
  if (remoteIp) body.set('remoteip', String(remoteIp).slice(0, 64));

  let result = null;
  try {
    const resp = await fetchImpl('https://challenges.cloudflare.com/turnstile/v0/siteverify', {
      method: 'POST',
      headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
      signal: typeof AbortSignal?.timeout === 'function' ? AbortSignal.timeout(10_000) : undefined,
      body
    });
    if (!resp.ok) {
      return { ok: false, reason: `siteverify_http_${resp.status}` };
    }
    result = await resp.json();
  } catch {
    return { ok: false, reason: 'siteverify_network_error' };
  }

  if (!result || result.success !== true) {
    return {
      ok: false,
      reason: Array.isArray(result?.['error-codes']) && result['error-codes'].length
        ? result['error-codes'].join(',')
        : 'siteverify_rejected'
    };
  }
  if (expectedAction && result.action !== expectedAction) {
    return { ok: false, reason: 'action_mismatch' };
  }
  const allowList = Array.isArray(expectedHostnames)
    ? expectedHostnames.map((h) => String(h).trim().toLowerCase()).filter(Boolean)
    : [];
  if (allowList.length > 0) {
    const gotHost = String(result.hostname || '').trim().toLowerCase();
    if (!gotHost || !allowList.includes(gotHost)) {
      return { ok: false, reason: 'hostname_mismatch' };
    }
  }
  return { ok: true, skipped: false, hostname: result.hostname || '', action: result.action || '' };
}

/**
 * Issues a single-use multi-layer DAO activation verification challenge.
 */
export async function issueDaoActivationChallenge(
  db,
  {
    parcelId,
    userSub,
    turnstileSiteKey = '',
    turnstileRequired = false,
    powDifficulty = DAO_CAPTCHA_DEFAULT_POW_DIFFICULTY,
    nowMs = Date.now(),
    ttlMs = DAO_CAPTCHA_TTL_MS
  }
) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const cleanUserSub = String(userSub || '').trim();
  if (!cleanParcelId || !cleanUserSub) {
    throw new McpServiceError('Valid parcel ID and signed-in user are required.', 400);
  }

  await ensureDaoChallengeTable(db);

  // Best-effort prune expired challenges older than 1 hour
  const pruneBeforeIso = new Date(nowMs - 60 * 60 * 1000).toISOString();
  await db
    .run('DELETE FROM dao_activation_challenges WHERE expires_at < ?', [pruneBeforeIso])
    .catch(() => {});

  const pickedGlyphs = shuffleArray(TILE_GLYPHS).slice(0, 9);
  const usedTags = new Set();
  const tiles = pickedGlyphs.map((g, idx) => {
    let tag = randomInt(11, 98);
    while (usedTags.has(tag)) tag = randomInt(11, 98);
    usedTags.add(tag);
    const ring = TILE_RINGS[(idx + randomInt(0, TILE_RINGS.length - 1)) % TILE_RINGS.length];
    const shape = TILE_SHAPES[randomInt(0, TILE_SHAPES.length - 1)];
    const rotationDeg = randomInt(-16, 16);
    return {
      id: `t_${randomHex(4)}`,
      glyph: g.glyph,
      label: g.label,
      ringName: ring.name,
      ringHex: ring.hex,
      shape,
      rotationDeg,
      tag
    };
  });

  const targets = shuffleArray(tiles).slice(0, 3);
  const math = buildArithmeticCheck();
  const id = `dcap_${randomHex(10)}`;
  const powPrefix = `sl-dao-${randomHex(8)}`;
  const safeDiff = Math.max(0, Math.min(5, Number(powDifficulty ?? DAO_CAPTCHA_DEFAULT_POW_DIFFICULTY)));
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + Math.max(30_000, Number(ttlMs) || DAO_CAPTCHA_TTL_MS)).toISOString();

  const answerPayload = `${id}|${cleanParcelId}|${cleanUserSub}|${targets.map((t) => t.id).join(',')}|${math.answer}`;
  const answerHash = await sha256Hex(answerPayload);

  await db.run(
    `INSERT INTO dao_activation_challenges (
      id, parcel_id, user_sub, answer_hash, pow_prefix, pow_difficulty,
      attempts, expires_at, used_at, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, '', ?)`,
    [id, cleanParcelId, cleanUserSub, answerHash, powPrefix, safeDiff, expiresAt, createdAt]
  );

  return {
    challengeId: id,
    parcelId: cleanParcelId,
    action: DAO_CAPTCHA_ACTION,
    expiresAt,
    ttlSeconds: Math.round((Math.max(30_000, Number(ttlMs) || DAO_CAPTCHA_TTL_MS)) / 1000),
    powPrefix,
    powDifficulty: safeDiff,
    tiles,
    sequenceLength: targets.length,
    prompts: targets.map((t, idx) => ({
      step: idx + 1,
      glyph: t.glyph,
      label: t.label,
      ringName: t.ringName,
      ringHex: t.ringHex,
      tag: t.tag,
      instruction: `Tap ${t.label} (#${t.tag})`
    })),
    mathPrompt: math.prompt,
    mathNoiseSeed: randomInt(100, 9999),
    turnstileRequired: Boolean(turnstileRequired && turnstileSiteKey),
    turnstileSiteKey: turnstileRequired && turnstileSiteKey ? turnstileSiteKey : ''
  };
}

/**
 * Verifies & burns a single-use DAO activation challenge (plus optional Turnstile + typed phrase).
 */
export async function verifyDaoActivationCaptcha(
  db,
  {
    parcelId,
    userSub,
    challengeId = '',
    selectedTileIds = [],
    mathAnswer = '',
    powNonce = '',
    confirmPhrase = '',
    landDisplayName = '',
    turnstileToken = '',
    turnstileSecret = '',
    turnstileHostnames = [],
    remoteIp = '',
    nowMs = Date.now(),
    fetchImpl = globalThis.fetch
  }
) {
  const cleanParcelId = normalizeParcelId(parcelId);
  const cleanUserSub = String(userSub || '').trim();
  const cleanChallengeId = String(challengeId || '').trim();

  if (!isValidIrreversibleConfirmPhrase(confirmPhrase, landDisplayName)) {
    throw new McpServiceError(
      'Type IRREVERSIBLE (or the exact Land name) to confirm permanent DAO delegation.',
      400,
      { code: 'CAPTCHA_PHRASE_REQUIRED' }
    );
  }

  if (String(turnstileSecret || '').trim()) {
    const ts = await verifyTurnstileToken({
      token: turnstileToken,
      secret: turnstileSecret,
      remoteIp,
      expectedAction: DAO_CAPTCHA_ACTION,
      expectedHostnames: turnstileHostnames,
      fetchImpl
    });
    if (!ts.ok) {
      throw new McpServiceError(
        'Cloudflare Turnstile verification failed. Please complete the widget and try again.',
        403,
        { code: 'CAPTCHA_TURNSTILE_FAILED', reason: ts.reason }
      );
    }
  }

  if (!cleanChallengeId) {
    throw new McpServiceError(
      'Human verification challenge is required before converting a Land to a DAO.',
      403,
      { code: 'CAPTCHA_REQUIRED' }
    );
  }

  await ensureDaoChallengeTable(db);
  const row = await db
    .get('SELECT * FROM dao_activation_challenges WHERE id = ?', [cleanChallengeId])
    .catch(() => null);

  if (!row || row.parcel_id !== cleanParcelId || row.user_sub !== cleanUserSub) {
    throw new McpServiceError(
      'Verification challenge not found or does not match this Land. Request a fresh challenge.',
      403,
      { code: 'CAPTCHA_INVALID' }
    );
  }
  if (row.used_at) {
    throw new McpServiceError(
      'This verification challenge was already used. Request a fresh challenge.',
      403,
      { code: 'CAPTCHA_REPLAYED' }
    );
  }
  const expMs = Date.parse(row.expires_at);
  if (!Number.isFinite(expMs) || nowMs > expMs) {
    throw new McpServiceError(
      'Verification challenge expired. Click "New Challenge" and try again.',
      403,
      { code: 'CAPTCHA_EXPIRED' }
    );
  }
  const prevAttempts = Number(row.attempts || 0);
  if (prevAttempts >= DAO_CAPTCHA_MAX_ATTEMPTS) {
    throw new McpServiceError(
      'Too many incorrect verification attempts. Request a new challenge.',
      429,
      { code: 'CAPTCHA_LOCKED' }
    );
  }

  const powOk = await verifyPowStamp(row.pow_prefix, powNonce, Number(row.pow_difficulty ?? 3));
  if (!powOk) {
    await db
      .run('UPDATE dao_activation_challenges SET attempts = attempts + 1 WHERE id = ?', [
        cleanChallengeId
      ])
      .catch(() => {});
    throw new McpServiceError(
      'Security proof-of-work stamp invalid or incomplete. Please retry.',
      403,
      { code: 'CAPTCHA_POW_INVALID' }
    );
  }

  const cleanTiles = Array.isArray(selectedTileIds)
    ? selectedTileIds.map((t) => String(t || '').trim()).filter(Boolean)
    : [];
  const cleanMath = String(mathAnswer ?? '').trim();
  const parsedMath = /^-?\d+$/.test(cleanMath) ? Number(cleanMath) : NaN;
  const candidatePayload = `${cleanChallengeId}|${cleanParcelId}|${cleanUserSub}|${cleanTiles.join(',')}|${
    Number.isFinite(parsedMath) ? parsedMath : '__bad__'
  }`;
  const candidateHash = await sha256Hex(candidatePayload);

  if (candidateHash !== row.answer_hash) {
    const nextAttempts = prevAttempts + 1;
    await db
      .run('UPDATE dao_activation_challenges SET attempts = ? WHERE id = ?', [
        nextAttempts,
        cleanChallengeId
      ])
      .catch(() => {});
    const left = Math.max(0, DAO_CAPTCHA_MAX_ATTEMPTS - nextAttempts);
    throw new McpServiceError(
      left > 0
        ? `Incorrect tile sequence or math answer (${left} attempt${left === 1 ? '' : 's'} remaining).`
        : 'Too many incorrect verification attempts. Request a new challenge.',
      left > 0 ? 403 : 429,
      { code: left > 0 ? 'CAPTCHA_ANSWER_MISMATCH' : 'CAPTCHA_LOCKED', attemptsRemaining: left }
    );
  }

  // Burn single-use challenge immediately
  const nowIso = new Date(nowMs).toISOString();
  await db.run('UPDATE dao_activation_challenges SET used_at = ? WHERE id = ?', [
    nowIso,
    cleanChallengeId
  ]);

  return {
    verified: true,
    challengeId: cleanChallengeId,
    turnstileVerified: Boolean(String(turnstileSecret || '').trim())
  };
}
