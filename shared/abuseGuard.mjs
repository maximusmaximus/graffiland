// @ts-check
/**
 * Layers 2, 3, and 4 — Shared Progressive Slowdown, Action Budgets, Account Trust Ramp,
 * Dual-Key IP Sybil Resistance, Signed Client Micro-PoW, Duplicate-Content Guard & Admin Controls.
 *
 * Zero Node-only built-ins: runs identically on Node Express (SQLite) and Cloudflare Workers (D1).
 * Avoids server-side sleep() tarpits; enforces stateless cooldown deadlines + client micro-PoW.
 */

import { recordOpsEvent } from './monitoringService.mjs';
import { buildNormalizedDuplicateText } from './textGuard.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

// Laid-back escalating cooldown ladder in seconds: 5s -> 10s -> 20s -> 45s -> 90s -> 3m (no 24h auto-lockouts)
export const COOLDOWN_BACKOFF_SECONDS = Object.freeze([5, 10, 20, 45, 90, 180]);
export const MAX_COOLDOWN_SECONDS = 180; // 3 minutes max for automatic rate limits
export const STRIKE_DECAY_HOURS = 0.5; // -1 strike every 30 minutes of clean behavior
export const USERNAME_CHANGE_COOLDOWN_DAYS = 1; // 24 hours
export const DEFAULT_DUPLICATE_WINDOW_SEC = 30; // 30 seconds
export const POW_CHALLENGE_TTL_SEC = 180; // 3 minutes
export const LEVEL1_STRIKE_THRESHOLD = 3;
export const LEVEL2_STRIKE_THRESHOLD = 15;
export const LEVEL3_STRIKE_THRESHOLD = 30;
export const MAX_STORED_STRIKES = 100;

/**
 * Laid-back action budgets (burst + sustained + minimal spacing + trust ramp).
 * Generous 10x ceilings so normal creators never hit slowdowns while true bot floods remain bounded.
 */
export const ABUSE_BUDGETS = Object.freeze({
  publish: {
    label: 'art publish',
    burstMax: 40,
    burstWindowSec: 600,
    newAccountBurstMax: 20,
    sustainedMax: 150,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 50,
    minSpacingSec: 2,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 180,
    duplicateWindowSec: 15
  },
  land_create: {
    label: 'new Land creation',
    burstMax: 20,
    burstWindowSec: 600,
    newAccountBurstMax: 10,
    sustainedMax: 80,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 30,
    minSpacingSec: 5,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 180,
    duplicateWindowSec: 30
  },
  land_settings: {
    label: 'Land settings update',
    burstMax: 160,
    burstWindowSec: 600,
    newAccountBurstMax: 100,
    sustainedMax: 600,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 300,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 15,
    duplicateWindowSec: 15
  },
  chat_message: {
    label: 'chat message',
    burstMax: 80,
    burstWindowSec: 60,
    newAccountBurstMax: 50,
    sustainedMax: 1200,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 600,
    microBurstMax: 30,
    microBurstWindowSec: 10,
    microBurstSlowModeSec: 5,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 10,
    duplicateWindowSec: 15
  },
  chat_admin: {
    label: 'chat admin / pin action',
    burstMax: 200,
    burstWindowSec: 600,
    newAccountBurstMax: 120,
    sustainedMax: 1200,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 600,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 15,
    duplicateWindowSec: 0
  },
  media_upload: {
    label: 'media upload',
    burstMax: 30,
    burstWindowSec: 600,
    newAccountBurstMax: 20,
    sustainedMax: 120,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 50,
    minSpacingSec: 0,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 30,
    duplicateWindowSec: 0
  },
  profile_update: {
    label: 'profile update',
    burstMax: 30,
    burstWindowSec: 3600,
    newAccountBurstMax: 30,
    sustainedMax: 100,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 60,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 30,
    duplicateWindowSec: 0
  },
  social_write: {
    label: 'land/social action',
    burstMax: 300,
    burstWindowSec: 600,
    newAccountBurstMax: 180,
    sustainedMax: 1600,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 800,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 15,
    duplicateWindowSec: 15
  },
  draft_save: {
    label: 'cloud draft save',
    burstMax: 600,
    burstWindowSec: 60,
    newAccountBurstMax: 400,
    sustainedMax: 6000,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 3000,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 5,
    duplicateWindowSec: 0
  },
  mcp_write: {
    label: 'MCP agent write',
    burstMax: 100,
    burstWindowSec: 60,
    newAccountBurstMax: 60,
    sustainedMax: 1200,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 600,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 15,
    duplicateWindowSec: 0
  },
  auth_anon: {
    label: 'authentication / registration',
    burstMax: 200,
    burstWindowSec: 60,
    newAccountBurstMax: 200,
    sustainedMax: 1000,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 1000,
    minSpacingSec: 0,
    dualKeyIp: true,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 5,
    duplicateWindowSec: 0
  },
  trigger_create: {
    label: 'trigger creation',
    burstMax: 60,
    burstWindowSec: 600,
    newAccountBurstMax: 30,
    sustainedMax: 300,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 100,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 20,
    duplicateWindowSec: 15
  },
  trigger_fire: {
    label: 'trigger activation',
    burstMax: 150,
    burstWindowSec: 60,
    newAccountBurstMax: 100,
    sustainedMax: 2000,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 800,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 5,
    duplicateWindowSec: 0
  },
  link_create: {
    label: 'entity link creation',
    burstMax: 60,
    burstWindowSec: 600,
    newAccountBurstMax: 30,
    sustainedMax: 300,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 100,
    minSpacingSec: 0,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 20,
    duplicateWindowSec: 15
  },
  proposal_create: {
    label: 'governance / edit proposal',
    burstMax: 50,
    burstWindowSec: 600,
    newAccountBurstMax: 30,
    sustainedMax: 250,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 80,
    minSpacingSec: 0,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 30,
    duplicateWindowSec: 30
  },
  proposal_respond: {
    label: 'proposal decision / vote',
    burstMax: 120,
    burstWindowSec: 300,
    newAccountBurstMax: 80,
    sustainedMax: 800,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 400,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 10,
    duplicateWindowSec: 0
  },
  dao_activate: {
    label: 'Land DAO activation',
    burstMax: 20,
    burstWindowSec: 600,
    newAccountBurstMax: 10,
    sustainedMax: 50,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 20,
    minSpacingSec: 3,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 180,
    duplicateWindowSec: 0
  },
  dao_vote: {
    label: 'Land DAO vote',
    burstMax: 100,
    burstWindowSec: 300,
    newAccountBurstMax: 60,
    sustainedMax: 600,
    sustainedWindowSec: 3600,
    newAccountSustainedMax: 300,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 10,
    duplicateWindowSec: 0
  },
  transport_propose: {
    label: 'Transport proposal',
    burstMax: 40,
    burstWindowSec: 600,
    newAccountBurstMax: 20,
    sustainedMax: 200,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 60,
    minSpacingSec: 1,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 30,
    duplicateWindowSec: 20
  },
  transport_execute: {
    label: 'Transport execution',
    burstMax: 60,
    burstWindowSec: 600,
    newAccountBurstMax: 30,
    sustainedMax: 300,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 100,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 20,
    duplicateWindowSec: 0
  },
  consensus_attest: {
    label: 'Physical Key camera attestation',
    burstMax: 30,
    burstWindowSec: 300,
    newAccountBurstMax: 15,
    sustainedMax: 180,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 60,
    minSpacingSec: 2,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 60,
    duplicateWindowSec: 0
  },
  activity_create: {
    label: 'Activity creation / proposal',
    burstMax: 30,
    burstWindowSec: 600,
    newAccountBurstMax: 15,
    sustainedMax: 150,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 40,
    minSpacingSec: 1,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 30,
    duplicateWindowSec: 20
  },
  checkpoint_create: {
    label: 'Spatial Checkpoint group or batch write',
    burstMax: 80,
    burstWindowSec: 600,
    newAccountBurstMax: 40,
    sustainedMax: 600,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 200,
    minSpacingSec: 0,
    dualKeyIp: true,
    requirePowAtLevel2: true,
    level3MinSpacingSec: 10,
    duplicateWindowSec: 0
  },
  checkpoint_cross: {
    label: 'Spatial Checkpoint crossing sync',
    burstMax: 180,
    burstWindowSec: 300,
    newAccountBurstMax: 120,
    sustainedMax: 3600,
    sustainedWindowSec: 86400,
    newAccountSustainedMax: 1200,
    minSpacingSec: 0,
    dualKeyIp: false,
    requirePowAtLevel2: false,
    level3MinSpacingSec: 2,
    duplicateWindowSec: 0
  }
});

export class AbuseGuardError extends Error {
  /**
   * @param {string} message
   * @param {{
   *   statusCode?: number,
   *   retryAfterSec?: number,
   *   cooldownLevel?: number,
   *   strikes?: number,
   *   scope?: string,
   *   code?: string,
   *   reason?: string,
   *   powChallenge?: any
   * }} [details]
   */
  constructor(message, details = {}) {
    super(message);
    this.name = 'AbuseGuardError';
    this.statusCode = Number(details.statusCode || 429);
    this.retryAfterSec = Math.max(0, Math.ceil(Number(details.retryAfterSec || 0)));
    this.cooldownLevel = Number(details.cooldownLevel || 0);
    this.strikes = Number(details.strikes || 0);
    this.scope = String(details.scope || '');
    this.code = String(details.code || (this.statusCode === 428 ? 'POW_REQUIRED' : 'ABUSE_COOLDOWN'));
    this.reason = String(details.reason || message);
    this.powChallenge = details.powChallenge || null;
    this.extra = {
      code: this.code,
      scope: this.scope,
      cooldownLevel: this.cooldownLevel,
      strikes: this.strikes,
      reason: this.reason,
      ...(this.retryAfterSec > 0 ? { retryAfterSec: this.retryAfterSec } : {}),
      ...(this.powChallenge ? { powChallenge: this.powChallenge } : {})
    };
  }
}

/**
 * Resolves whether strict production budgets & cooldowns are active.
 * Production (Cloudflare Workers and Express) is ALWAYS strict.
 * Under `node --test`, legacy unrelated tests run in relaxed threshold mode (still exercising all
 * DB tables, hashing, and Layer 1 text guards) unless `ABUSE_GUARD_STRICT=1` or `strict: true` is passed.
 * @param {{ strict?: boolean, env?: Record<string, any> }} [opts]
 */
export function isStrictAbuseGuardActive({ strict, env } = {}) {
  if (strict === true) return true;
  if (strict === false) return false;
  if (env && (env.ABUSE_GUARD_STRICT === '1' || env.ABUSE_GUARD_STRICT === 'true')) return true;
  if (env && (env.ABUSE_GUARD_TEST_RELAXED === '1' || env.ABUSE_GUARD_TEST_RELAXED === 'true')) {
    return false;
  }
  if (typeof process !== 'undefined' && process?.env) {
    if (process.env.ABUSE_GUARD_STRICT === '1' || process.env.ABUSE_GUARD_STRICT === 'true') {
      return true;
    }
    if (process.env.NODE_TEST_CONTEXT) {
      return false;
    }
  }
  return true;
}

/**
 * Formats a concise human countdown string ("15s", "2m 10s", "1h 5m").
 * @param {number} sec
 */
export function formatCooldownDuration(sec) {
  const s = Math.max(1, Math.ceil(Number(sec || 0)));
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remS = s % 60;
  if (mins < 60) return remS > 0 ? `${mins}m ${remS}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

// ─── Web Crypto Helpers (Node + Cloudflare Worker compatible) ────────────────

function bytesToHex(bytes) {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join('');
}

function toBase64Url(str) {
  const bytes = new TextEncoder().encode(str);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/g, '');
}

function fromBase64Url(b64u) {
  const norm = String(b64u || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) bytes[i] = bin.charCodeAt(i);
  return new TextDecoder().decode(bytes);
}

async function sha256Bytes(input) {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  const buf = await globalThis.crypto.subtle.digest('SHA-256', bytes);
  return new Uint8Array(buf);
}

export async function sha256Hex(input) {
  return bytesToHex(await sha256Bytes(input));
}

async function hmacSha256Hex(secret, message) {
  const key = await globalThis.crypto.subtle.importKey(
    'raw',
    new TextEncoder().encode(String(secret || 'sprayland-abuse-guard-default')),
    { name: 'HMAC', hash: 'SHA-256' },
    false,
    ['sign']
  );
  const sig = await globalThis.crypto.subtle.sign(
    'HMAC',
    key,
    new TextEncoder().encode(String(message || ''))
  );
  return bytesToHex(new Uint8Array(sig));
}

function timingSafeHexEqual(a, b) {
  const sa = String(a || '');
  const sb = String(b || '');
  if (!sa || sa.length !== sb.length) return false;
  let diff = 0;
  for (let i = 0; i < sa.length; i += 1) {
    diff |= sa.charCodeAt(i) ^ sb.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Counts leading zero bits in a byte buffer (used by SHA-256 micro-PoW verification).
 * @param {Uint8Array} bytes
 */
export function countLeadingZeroBits(bytes) {
  let bits = 0;
  for (let i = 0; i < bytes.length; i += 1) {
    const b = bytes[i];
    if (b === 0) {
      bits += 8;
    } else {
      bits += Math.clz32(b) - 24;
      break;
    }
  }
  return bits;
}

/**
 * Extracts client IP cleanly from either Express `req` or Fetch `Request`.
 * @param {any} reqOrRequest
 */
export function extractClientIp(reqOrRequest) {
  if (!reqOrRequest) return '';
  // Fetch Request (Cloudflare Worker)
  if (typeof reqOrRequest.headers?.get === 'function') {
    const cfIp = String(reqOrRequest.headers.get('CF-Connecting-IP') || '').trim();
    if (cfIp) return cfIp;
    const xff = String(reqOrRequest.headers.get('X-Forwarded-For') || '')
      .split(',')[0]
      .trim();
    if (xff) return xff;
    return '';
  }
  // Express Request
  const headers = reqOrRequest.headers || {};
  const cfIp = String(headers['cf-connecting-ip'] || '').trim();
  if (cfIp) return cfIp;
  const xff = String(headers['x-forwarded-for'] || '')
    .split(',')[0]
    .trim();
  if (xff) return xff;
  return String(reqOrRequest.ip || reqOrRequest.socket?.remoteAddress || '').trim();
}

/**
 * Extracts micro-PoW headers from either Express `req` or Fetch `Request`.
 * @param {any} reqOrRequest
 */
export function extractPowHeaders(reqOrRequest) {
  if (!reqOrRequest) return { powToken: '', powNonce: '' };
  if (typeof reqOrRequest.headers?.get === 'function') {
    return {
      powToken: String(reqOrRequest.headers.get('X-Abuse-Pow-Token') || '').trim(),
      powNonce: String(reqOrRequest.headers.get('X-Abuse-Pow-Nonce') || '').trim()
    };
  }
  const h = reqOrRequest.headers || {};
  return {
    powToken: String(h['x-abuse-pow-token'] || '').trim(),
    powNonce: String(h['x-abuse-pow-nonce'] || '').trim()
  };
}

/**
 * Computes a salted non-reversible IP actor key (`ip:<16hex>`) so raw IPs are never persisted.
 * @param {string} rawIp
 * @param {string} [secret]
 */
export async function hashClientIp(rawIp, secret = '') {
  const clean = String(rawIp || '')
    .trim()
    .replace(/^::ffff:/i, '');
  if (!clean) return '';
  const digest = await hmacSha256Hex(`abuse-ip-v1:${secret || 'default'}`, clean);
  return `ip:${digest.slice(0, 16)}`;
}

// ─── Strike Decay, Cooldown Escalation & Trust Ramp ──────────────────────────

/**
 * Computes current effective strike count after automatic time decay (-1 strike per 30m clean).
 * @param {any} row
 * @param {number} [nowMs]
 */
export function computeDecayedStrikes(row, nowMs = Date.now()) {
  const rawStrikes = Math.max(0, Number(row?.strikes || 0));
  if (rawStrikes <= 0) return 0;
  const lastMs = row?.last_strike_at ? Date.parse(String(row.last_strike_at)) : 0;
  if (!Number.isFinite(lastMs) || lastMs <= 0) return rawStrikes;
  const elapsedHours = Math.max(0, (nowMs - lastMs) / (3600 * 1000));
  const decayed = Math.floor(elapsedHours / STRIKE_DECAY_HOURS);
  return Math.max(0, rawStrikes - decayed);
}

/**
 * Computes effective automatic cooldown remaining (seconds), clamping any legacy pre-deploy
 * long lockouts (e.g. old 24h deadlines) against `last_strike_at + MAX_COOLDOWN_SECONDS`
 * so users stuck on old 24h timers are immediately freed upon deploy.
 * Manual admin mutes are tracked separately in `manual_mute_until` and are unaffected.
 * @param {any} row
 * @param {number} [nowMs]
 */
export function computeEffectiveAutoCooldownSec(row, nowMs = Date.now()) {
  const rawCooldownMs = row?.cooldown_until ? Date.parse(String(row.cooldown_until)) : 0;
  if (!Number.isFinite(rawCooldownMs) || rawCooldownMs <= nowMs) return 0;
  const lastStrikeMs = row?.last_strike_at ? Date.parse(String(row.last_strike_at)) : 0;
  const cappedMs =
    Number.isFinite(lastStrikeMs) && lastStrikeMs > 0
      ? Math.min(rawCooldownMs, lastStrikeMs + MAX_COOLDOWN_SECONDS * 1000)
      : Math.min(rawCooldownMs, nowMs + MAX_COOLDOWN_SECONDS * 1000);
  if (!Number.isFinite(cappedMs) || cappedMs <= nowMs) return 0;
  return Math.min(MAX_COOLDOWN_SECONDS, Math.ceil((cappedMs - nowMs) / 1000));
}

/**
 * Maps effective strike count + manual admin mute state to Friction Ladder level (0–3).
 * @param {number} effectiveStrikes
 * @param {boolean} [manualMuteActive=false]
 */
export function resolveCooldownLevel(effectiveStrikes, manualMuteActive = false) {
  if (manualMuteActive || effectiveStrikes >= LEVEL3_STRIKE_THRESHOLD) return 3;
  if (effectiveStrikes >= LEVEL2_STRIKE_THRESHOLD) return 2;
  if (effectiveStrikes >= LEVEL1_STRIKE_THRESHOLD) return 1;
  return 0;
}

/**
 * Returns backoff cooldown duration (seconds) for a given strike count.
 * Trip 1 -> 5s, Trip 2 -> 10s, Trip 3 -> 20s, Trip 4 -> 45s, Trip 5 -> 90s, Trip 6+ -> 3m.
 * @param {number} strikes
 */
export function getBackoffSecondsForStrikes(strikes) {
  const idx = Math.min(
    COOLDOWN_BACKOFF_SECONDS.length - 1,
    Math.max(0, Math.floor(Number(strikes || 1)) - 1)
  );
  return COOLDOWN_BACKOFF_SECONDS[idx];
}

/**
 * Computes PoW difficulty bits for Level 2+ accounts (~0.2s to ~1.2s in browser).
 * @param {number} effectiveStrikes
 */
export function getPowDifficultyBits(effectiveStrikes) {
  if (effectiveStrikes >= LEVEL3_STRIKE_THRESHOLD) return 16;
  if (effectiveStrikes >= 20) return 15;
  return 14;
}

/**
 * Layer 4 — Account Trust Ramp assessment.
 * Accounts < 24h old without Passkey or verified IRL interaction start at tighter burst/daily limits
 * and graduate immediately once they enroll a Passkey, verify an IRL visit, or age past 24h.
 * @param {DbAdapter} db
 * @param {any} user
 * @param {number} [nowMs]
 */
export async function computeAccountTrust(db, user, nowMs = Date.now()) {
  if (!user?.id) {
    return { tier: 'anon', accountAgeHours: 0, hasPasskey: false, hasVerifiedIrl: false };
  }
  if (user.is_admin || user.isAdmin) {
    return { tier: 'admin', accountAgeHours: 9999, hasPasskey: true, hasVerifiedIrl: true };
  }

  let createdAt = user.created_at || user.createdAt || '';
  if (!createdAt && db) {
    const uRow = await db
      .get('SELECT created_at, is_admin FROM users WHERE id = ?', [user.id])
      .catch(() => null);
    if (uRow?.is_admin) {
      return { tier: 'admin', accountAgeHours: 9999, hasPasskey: true, hasVerifiedIrl: true };
    }
    createdAt = uRow?.created_at || '';
  }

  const createdMs = createdAt ? Date.parse(String(createdAt)) : 0;
  const accountAgeHours =
    Number.isFinite(createdMs) && createdMs > 0 ? Math.max(0, (nowMs - createdMs) / 3600000) : 0;

  let hasPasskey = false;
  let hasVerifiedIrl = false;
  if (db) {
    const [pkRow, irlRow] = await Promise.all([
      db.get('SELECT COUNT(*) AS c FROM user_passkeys WHERE user_id = ?', [user.id]).catch(() => null),
      db
        .get(
          `SELECT 1 AS ok FROM land_steward_state
           WHERE (first_human_sub = ? OR last_human_interaction_sub = ? OR steward_sub = ?)
             AND had_human_interaction = 1
           LIMIT 1`,
          [user.id, user.id, user.id]
        )
        .catch(() => null)
    ]);
    hasPasskey = Number(pkRow?.c || 0) > 0;
    hasVerifiedIrl = Boolean(irlRow?.ok);
  }

  if (hasPasskey || hasVerifiedIrl || accountAgeHours >= 24) {
    return { tier: 'trusted', accountAgeHours, hasPasskey, hasVerifiedIrl };
  }
  return { tier: 'new', accountAgeHours, hasPasskey, hasVerifiedIrl };
}

// ─── Signed Micro-PoW Challenge & Verification ───────────────────────────────

/**
 * Issues a signed short-lived SHA-256 micro-PoW challenge token.
 * @param {{ actorKey: string, scope: string, difficultyBits?: number, secret?: string, ttlSec?: number, nowMs?: number }} opts
 */
export async function issuePowChallenge({
  actorKey,
  scope,
  difficultyBits = 16,
  secret = '',
  ttlSec = POW_CHALLENGE_TTL_SEC,
  nowMs = Date.now()
}) {
  const challengeId = `pow_${globalThis.crypto.randomUUID().replace(/-/g, '').slice(0, 16)}`;
  const issuedAt = nowMs;
  const expiresAt = nowMs + Math.max(30, ttlSec) * 1000;
  const payload = {
    id: challengeId,
    a: String(actorKey || ''),
    s: String(scope || ''),
    d: Math.max(8, Math.min(22, Number(difficultyBits) || 16)),
    iat: issuedAt,
    exp: expiresAt
  };
  const encoded = toBase64Url(JSON.stringify(payload));
  const sig = await hmacSha256Hex(`abuse-pow-v1:${secret || 'default'}`, encoded);
  const token = `${encoded}.${sig}`;
  return {
    challengeId,
    actorKey: payload.a,
    scope: payload.s,
    difficultyBits: payload.d,
    issuedAt,
    expiresAt,
    token
  };
}

/**
 * Verifies a client-solved micro-PoW response and consumes it single-use in `abuse_pow_used`.
 * @param {DbAdapter} db
 * @param {{ token: string, nonce: string, expectedActorKey: string, expectedScope: string, secret?: string, nowMs?: number }} opts
 */
export async function verifyPowResponse(
  db,
  { token, nonce, expectedActorKey, expectedScope, secret = '', nowMs = Date.now() }
) {
  const cleanToken = String(token || '').trim();
  const cleanNonce = String(nonce || '').trim();
  if (!cleanToken || !cleanNonce || cleanNonce.length > 64) {
    return { ok: false, reason: 'Missing proof-of-work solution.' };
  }
  const dotIdx = cleanToken.indexOf('.');
  if (dotIdx <= 0) {
    return { ok: false, reason: 'Malformed proof-of-work challenge token.' };
  }
  const encoded = cleanToken.slice(0, dotIdx);
  const providedSig = cleanToken.slice(dotIdx + 1);
  const expectedSig = await hmacSha256Hex(`abuse-pow-v1:${secret || 'default'}`, encoded);
  if (!timingSafeHexEqual(providedSig, expectedSig)) {
    return { ok: false, reason: 'Invalid proof-of-work challenge signature.' };
  }

  let payload;
  try {
    payload = JSON.parse(fromBase64Url(encoded));
  } catch {
    return { ok: false, reason: 'Corrupt proof-of-work payload.' };
  }

  if (!payload?.id || !payload?.a || !payload?.s) {
    return { ok: false, reason: 'Incomplete proof-of-work payload.' };
  }
  if (nowMs > Number(payload.exp || 0)) {
    return { ok: false, reason: 'Security check challenge expired. Retrying automatically.' };
  }
  if (String(payload.a) !== String(expectedActorKey) || String(payload.s) !== String(expectedScope)) {
    return { ok: false, reason: 'Security check challenge does not match this request.' };
  }

  const digest = await sha256Bytes(`${cleanToken}:${cleanNonce}`);
  const zeroBits = countLeadingZeroBits(digest);
  const reqBits = Math.max(8, Math.min(22, Number(payload.d) || 16));
  if (zeroBits < reqBits) {
    return { ok: false, reason: `Insufficient proof-of-work difficulty (${zeroBits}/${reqBits} bits).` };
  }

  // Enforce strict single-use replay protection
  if (db) {
    try {
      const existing = await db.get('SELECT challenge_id FROM abuse_pow_used WHERE challenge_id = ?', [
        payload.id
      ]);
      if (existing) {
        return { ok: false, reason: 'Security check solution was already used.' };
      }
      await db.run(
        `INSERT INTO abuse_pow_used (challenge_id, actor_key, used_at, expires_at)
         VALUES (?, ?, ?, ?)`,
        [
          payload.id,
          String(expectedActorKey),
          new Date(nowMs).toISOString(),
          new Date(Number(payload.exp)).toISOString()
        ]
      );
    } catch {
      return { ok: false, reason: 'Security check solution was already used.' };
    }
  }

  return { ok: true, challengeId: payload.id, difficultyBits: reqBits };
}

// ─── Strike Persistence & Cooldown Escalation ────────────────────────────────

/**
 * Records a strike for an actor, computes escalated cooldown, sets Level 3 ticker suppression,
 * and logs an operational alert.
 * @param {DbAdapter} db
 * @param {{
 *   actorKey: string,
 *   actorType?: 'user' | 'ip',
 *   userId?: string,
 *   username?: string,
 *   scope?: string,
 *   reason?: string,
 *   severity?: number,
 *   applyCooldown?: boolean,
 *   customCooldownSec?: number,
 *   nowMs?: number
 * }} opts
 */
export async function recordAbuseStrike(
  db,
  {
    actorKey,
    actorType = 'user',
    userId = '',
    username = '',
    scope = 'api',
    reason = 'Rate or policy threshold exceeded',
    severity = 1,
    applyCooldown = true,
    customCooldownSec = 0,
    nowMs = Date.now()
  }
) {
  if (!db || !actorKey) {
    return { strikes: 1, cooldownLevel: 0, retryAfterSec: COOLDOWN_BACKOFF_SECONDS[0], tickerSuppressed: false };
  }

  const nowIso = new Date(nowMs).toISOString();
  const existing = await db
    .get('SELECT * FROM abuse_strikes WHERE actor_key = ?', [actorKey])
    .catch(() => null);

  const decayedPrev = computeDecayedStrikes(existing, nowMs);
  const nextStrikes = Math.min(MAX_STORED_STRIKES, decayedPrev + Math.max(1, Number(severity || 1)));
  const totalViolations = Number(existing?.total_violations || 0) + 1;
  const manualMuteMs = existing?.manual_mute_until ? Date.parse(existing.manual_mute_until) : 0;
  const manualMuteActive = Number.isFinite(manualMuteMs) && manualMuteMs > nowMs;
  const cooldownLevel = resolveCooldownLevel(nextStrikes, manualMuteActive);

  let retryAfterSec = 0;
  let cooldownUntilIso = String(existing?.cooldown_until || '');
  if (applyCooldown) {
    const baseSec =
      customCooldownSec > 0 ? Math.ceil(customCooldownSec) : getBackoffSecondsForStrikes(nextStrikes);
    const prevRemainingSec = computeEffectiveAutoCooldownSec(existing, nowMs);
    // Gentle capped backoff — never multiply remaining timer on retry
    retryAfterSec = Math.min(MAX_COOLDOWN_SECONDS, Math.max(baseSec, prevRemainingSec));
    cooldownUntilIso = new Date(nowMs + retryAfterSec * 1000).toISOString();
  }

  const tickerSuppressed = cooldownLevel >= 3 || Number(existing?.ticker_suppressed || 0) === 1;

  await db.run(
    `INSERT INTO abuse_strikes (
       actor_key, actor_type, user_id, username, strikes, total_violations,
       last_strike_at, cooldown_until, last_reason, last_scope,
       manual_mute_until, ticker_suppressed, admin_note, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON CONFLICT(actor_key) DO UPDATE SET
       user_id = CASE WHEN excluded.user_id != '' THEN excluded.user_id ELSE abuse_strikes.user_id END,
       username = CASE WHEN excluded.username != '' THEN excluded.username ELSE abuse_strikes.username END,
       strikes = excluded.strikes,
       total_violations = excluded.total_violations,
       last_strike_at = excluded.last_strike_at,
       cooldown_until = excluded.cooldown_until,
       last_reason = excluded.last_reason,
       last_scope = excluded.last_scope,
       ticker_suppressed = CASE
         WHEN excluded.ticker_suppressed = 1 THEN 1
         ELSE abuse_strikes.ticker_suppressed
       END,
       updated_at = excluded.updated_at`,
    [
      actorKey,
      actorType,
      String(userId || ''),
      String(username || ''),
      nextStrikes,
      totalViolations,
      nowIso,
      cooldownUntilIso,
      String(reason || '').slice(0, 240),
      String(scope || 'api').slice(0, 48),
      String(existing?.manual_mute_until || ''),
      tickerSuppressed ? 1 : 0,
      String(existing?.admin_note || ''),
      nowIso
    ]
  );

  await recordOpsEvent(db, {
    category: cooldownLevel >= 3 ? 'abuse_escalation' : 'rate_limit',
    status: cooldownLevel >= 3 ? 'error' : 'warn',
    actorId: actorKey,
    detail: `L${cooldownLevel} strike #${nextStrikes} on ${scope}: ${String(reason || '').slice(0, 180)}`,
    metricValue: nextStrikes
  }).catch(() => {});

  return {
    strikes: nextStrikes,
    cooldownLevel,
    retryAfterSec,
    cooldownUntil: cooldownUntilIso,
    tickerSuppressed
  };
}

/**
 * Helper to record a policy violation strike when Layer 1 (`textGuard`) rejects prohibited content,
 * phishing URLs, Zalgo floods, or platform impersonation.
 * @param {DbAdapter} db
 * @param {{ user?: any, req?: any, scope: string, reason: string, secret?: string, strict?: boolean, env?: any }} opts
 */
export async function recordPolicyViolationStrike(
  db,
  { user = null, req = null, scope = 'text_policy', reason = 'Policy violation', secret = '', strict, env }
) {
  if (!db) return null;
  const strictMode = isStrictAbuseGuardActive({ strict, env });
  const userKey = user?.id ? `user:${user.id}` : '';
  const ipRaw = extractClientIp(req);
  const ipKey = !userKey && ipRaw ? await hashClientIp(ipRaw, secret) : '';
  const actorKey = userKey || ipKey;
  if (!actorKey) return null;
  return recordAbuseStrike(db, {
    actorKey,
    actorType: userKey ? 'user' : 'ip',
    userId: user?.id || '',
    username: user?.username || '',
    scope,
    reason,
    severity: 1,
    applyCooldown: strictMode
  }).catch(() => null);
}

// ─── Bucket Counter & Duplicate-Content Helpers ──────────────────────────────

async function incrementBucket(db, { bucketKey, windowSec, nowMs }) {
  const nowSec = Math.floor(nowMs / 1000);
  const wSec = Math.max(5, Number(windowSec || 60));
  const bucketStart = nowSec - (nowSec % wSec);
  const resetAfterSec = Math.max(1, bucketStart + wSec - nowSec);
  const nowIso = new Date(nowMs).toISOString();

  await db.run(
    `INSERT INTO api_rate_limits (bucket_key, window_start, req_count, updated_at)
     VALUES (?, ?, 1, ?)
     ON CONFLICT(bucket_key, window_start) DO UPDATE SET
       req_count = api_rate_limits.req_count + 1,
       updated_at = excluded.updated_at`,
    [bucketKey.slice(0, 128), bucketStart, nowIso]
  );

  const row = await db.get(
    'SELECT req_count FROM api_rate_limits WHERE bucket_key = ? AND window_start = ?',
    [bucketKey.slice(0, 128), bucketStart]
  );
  return { count: Number(row?.req_count || 1), resetAfterSec };
}

/**
 * Lightweight deterministic fingerprint of a 3D artwork's geometry or catalog model
 * so two distinct artworks on the same Land with similar titles/descriptions are
 * never falsely flagged as duplicate publishes.
 * @param {{ voxels?: any[], customModel?: any, catalogItemId?: string, modelUrl?: string }} [art]
 */
export function buildPublishArtFingerprint({
  voxels = [],
  customModel = null,
  catalogItemId = '',
  modelUrl = ''
} = {}) {
  const modelKey = String(
    catalogItemId ||
      customModel?.catalogItemId ||
      customModel?.modelUrl ||
      modelUrl ||
      ''
  ).trim();
  if (modelKey) {
    const scaleNum = Number(customModel?.scale ?? 1);
    const scaleTag = Number.isFinite(scaleNum) ? scaleNum.toFixed(2) : '1.00';
    return `model:${modelKey.slice(0, 120)}:${scaleTag}`;
  }
  if (Array.isArray(voxels) && voxels.length > 0) {
    const n = voxels.length;
    const fmt = (v) => {
      if (!v || typeof v !== 'object') return '';
      const x = Math.round((Number(v.x) || 0) * 20);
      const y = Math.round((Number(v.y) || 0) * 20);
      const z = Math.round((Number(v.z) || 0) * 20);
      const c = String(v.color || v.c || '').trim().toLowerCase();
      return `${x},${y},${z},${c}`;
    };
    const first = fmt(voxels[0]);
    const mid = fmt(voxels[Math.floor(n / 2)]);
    const last = fmt(voxels[n - 1]);
    return `vox:${n}:${first}|${mid}|${last}`;
  }
  return '';
}

/**
 * Checks & records a short-window duplicate-content hash for `(actorKey, scope, normalizedPayload)`.
 * Rejects repeated identical submissions within `windowSec` and reports exact remaining seconds.
 * @param {DbAdapter} db
 * @param {{ actorKey: string, scope: string, payloadParts: string[], windowSec?: number, nowMs?: number }} opts
 */
export async function checkDuplicateContent(
  db,
  { actorKey, scope, payloadParts = [], windowSec = DEFAULT_DUPLICATE_WINDOW_SEC, nowMs = Date.now() }
) {
  if (!db || !actorKey || windowSec <= 0) return { duplicate: false, digestKey: '', remainingSec: 0 };
  const normalized = buildNormalizedDuplicateText(payloadParts);
  if (!normalized || normalized.length < 3) return { duplicate: false, digestKey: '', remainingSec: 0 };

  const digestKey = await sha256Hex(`${actorKey}|${scope}|${normalized}`);
  const nowIso = new Date(nowMs).toISOString();
  const existing = await db
    .get('SELECT digest_key, expires_at FROM abuse_content_hashes WHERE digest_key = ?', [digestKey])
    .catch(() => null);

  if (existing && existing.expires_at) {
    const expiresMs = Date.parse(existing.expires_at);
    if (Number.isFinite(expiresMs) && expiresMs > nowMs) {
      const remainingSec = Math.max(1, Math.ceil((expiresMs - nowMs) / 1000));
      return { duplicate: true, digestKey, remainingSec };
    }
  }

  const expiresIso = new Date(nowMs + windowSec * 1000).toISOString();
  await db
    .run(
      `INSERT INTO abuse_content_hashes (digest_key, actor_key, scope, created_at, expires_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(digest_key) DO UPDATE SET
         created_at = excluded.created_at,
         expires_at = excluded.expires_at`,
      [digestKey, actorKey, scope, nowIso, expiresIso]
    )
    .catch(() => {});

  return { duplicate: false, digestKey, remainingSec: 0 };
}

/**
 * Releases a guard's recorded duplicate-content hash and restores its prior spacing timestamp
 * whenever a guarded write (such as art publishing) fails validation, hits a 409 Auto-Fit
 * collision, or fails upstream (IPFS/RPC) before actually persisting.
 * Prevents failed attempts from poisoning immediate retries or Auto-Fit submissions.
 * @param {DbAdapter} db
 * @param {any} guardResult
 */
export async function releaseAbuseGuardOnFailure(db, guardResult) {
  if (!db || !guardResult?.rollbackContext) return;
  const { duplicateDigestKey = '', actionScopeKey = '', previousActionRow = null } =
    guardResult.rollbackContext;
  if (duplicateDigestKey) {
    await db
      .run('DELETE FROM abuse_content_hashes WHERE digest_key = ?', [duplicateDigestKey])
      .catch(() => {});
  }
  if (actionScopeKey) {
    if (previousActionRow?.last_action_at) {
      await db
        .run(
          `UPDATE abuse_action_timestamps
           SET last_action_at = ?, burst_count = ?, burst_window_start = ?, updated_at = ?
           WHERE actor_scope_key = ?`,
          [
            previousActionRow.last_action_at,
            Number(previousActionRow.burst_count || 1),
            Number(previousActionRow.burst_window_start || 0),
            previousActionRow.updated_at || previousActionRow.last_action_at,
            actionScopeKey.slice(0, 140)
          ]
        )
        .catch(() => {});
    } else {
      await db
        .run('DELETE FROM abuse_action_timestamps WHERE actor_scope_key = ?', [
          actionScopeKey.slice(0, 140)
        ])
        .catch(() => {});
    }
  }
}

/**
 * SHA-256 media deduplication lookup/recording for OG previews, avatars, headers, and 3D models.
 * @param {DbAdapter} db
 * @param {{ actorKey: string, scope: string, content: string | Uint8Array, storageUrl?: string, nowMs?: number }} opts
 */
export async function checkOrRecordMediaUploadDedupe(
  db,
  { actorKey, scope, content, storageUrl = '', nowMs = Date.now() }
) {
  if (!db || !actorKey || !content) return { deduplicated: false, contentSha256: '', storageUrl: '' };
  const contentSha256 = await sha256Hex(content);
  const existing = await db
    .get(
      `SELECT content_sha256, storage_url FROM media_upload_hashes
       WHERE actor_key = ? AND scope = ? AND content_sha256 = ?`,
      [actorKey, scope, contentSha256]
    )
    .catch(() => null);
  if (existing) {
    return {
      deduplicated: true,
      contentSha256,
      storageUrl: existing.storage_url || ''
    };
  }
  await db
    .run(
      `INSERT OR IGNORE INTO media_upload_hashes (actor_key, scope, content_sha256, storage_url, created_at)
       VALUES (?, ?, ?, ?, ?)`,
      [actorKey, scope, contentSha256, String(storageUrl || ''), new Date(nowMs).toISOString()]
    )
    .catch(() => {});
  return { deduplicated: false, contentSha256, storageUrl: '' };
}

// ─── Unified Progressive Slowdown Enforcement Entry Point ────────────────────

async function evaluateSingleActorGuard(
  db,
  {
    actorKey,
    actorType,
    parentUserKey = '',
    userId = '',
    username = '',
    scope,
    budget,
    resourceKey = '',
    trust,
    powToken = '',
    powNonce = '',
    secret = '',
    strictMode = true,
    duplicatePayload = null,
    powDifficultyOverride = 0,
    nowMs = Date.now()
  }
) {
  // Admins bypass cooldown lockout & PoW so operators can always respond to incidents
  if (trust?.tier === 'admin') {
    return { allowed: true, level: 0, strikes: 0, trust };
  }

  const [strikeRow, parentRow] = await Promise.all([
    db.get('SELECT * FROM abuse_strikes WHERE actor_key = ?', [actorKey]).catch(() => null),
    parentUserKey && parentUserKey !== actorKey
      ? db.get('SELECT manual_mute_until FROM abuse_strikes WHERE actor_key = ?', [parentUserKey]).catch(() => null)
      : Promise.resolve(null)
  ]);
  const effectiveStrikes = computeDecayedStrikes(strikeRow, nowMs);
  const manualMuteMs = strikeRow?.manual_mute_until ? Date.parse(strikeRow.manual_mute_until) : 0;
  const parentMuteMs = parentRow?.manual_mute_until ? Date.parse(parentRow.manual_mute_until) : 0;
  const effectiveMuteMs = Math.max(
    Number.isFinite(manualMuteMs) ? manualMuteMs : 0,
    Number.isFinite(parentMuteMs) ? parentMuteMs : 0
  );
  const manualMuteActive = effectiveMuteMs > nowMs;
  const level = resolveCooldownLevel(effectiveStrikes, manualMuteActive);

  // 1. Active cooldown (scoped per-action, capped <= MAX_COOLDOWN_SECONDS, NO 1.5x retry penalty)
  //    or global moderator manual mute check
  const activeCooldownSec = computeEffectiveAutoCooldownSec(strikeRow, nowMs);
  const lastScope = String(strikeRow?.last_scope || '').trim();
  const autoCooldownAppliesToScope = activeCooldownSec > 0 && (!lastScope || lastScope === scope);
  const manualMuteSec = manualMuteActive ? Math.ceil((effectiveMuteMs - nowMs) / 1000) : 0;

  if (strictMode && (manualMuteSec > 0 || autoCooldownAppliesToScope)) {
    const finalRetrySec = manualMuteActive ? Math.max(activeCooldownSec, manualMuteSec) : activeCooldownSec;
    const reason = manualMuteActive
      ? 'This account is temporarily in a moderator cooling period.'
      : `Please slow down (${budget.label}). Wait ${formatCooldownDuration(finalRetrySec)} before retrying.`;
    throw new AbuseGuardError(reason, {
      statusCode: 429,
      retryAfterSec: finalRetrySec,
      cooldownLevel: Math.max(1, level),
      strikes: effectiveStrikes,
      scope: manualMuteActive ? 'global' : scope,
      code: 'ABUSE_COOLDOWN',
      reason
    });
  }

  // 2. Level 3 — Feature Cooling Box (10% quota / 24h block on new Land creation)
  if (strictMode && level >= 3) {
    if (budget.level3BlockSec) {
      const waitSec = budget.level3BlockSec;
      const reason = `Account is in a 24h cooling period for ${budget.label} due to repeated abuse triggers.`;
      throw new AbuseGuardError(reason, {
        statusCode: 429,
        retryAfterSec: waitSec,
        cooldownLevel: 3,
        strikes: effectiveStrikes,
        scope,
        code: 'ABUSE_COOLING_BOX',
        reason
      });
    }
  }

  // 3. Level 2+ — Signed Client Micro-PoW Step-Up Challenge (428 Precondition Required)
  if (strictMode && level >= 2 && budget.requirePowAtLevel2) {
    const diffBits =
      powDifficultyOverride > 0 ? powDifficultyOverride : getPowDifficultyBits(effectiveStrikes);
    if (!powToken || !powNonce) {
      const powChallenge = await issuePowChallenge({
        actorKey,
        scope,
        difficultyBits: diffBits,
        secret,
        nowMs
      });
      throw new AbuseGuardError('Quick security check required before continuing.', {
        statusCode: 428,
        cooldownLevel: level,
        strikes: effectiveStrikes,
        scope,
        code: 'POW_REQUIRED',
        reason: 'Recent burst or policy warnings require a quick browser security check.',
        powChallenge
      });
    }

    const powVerdict = await verifyPowResponse(db, {
      token: powToken,
      nonce: powNonce,
      expectedActorKey: actorKey,
      expectedScope: scope,
      secret,
      nowMs
    });
    if (!powVerdict.ok) {
      const freshChallenge = await issuePowChallenge({
        actorKey,
        scope,
        difficultyBits: diffBits,
        secret,
        nowMs
      });
      throw new AbuseGuardError(powVerdict.reason || 'Security check failed; please retry.', {
        statusCode: 428,
        cooldownLevel: level,
        strikes: effectiveStrikes,
        scope,
        code: 'POW_REQUIRED',
        reason: powVerdict.reason || 'Security check verification failed.',
        powChallenge: freshChallenge
      });
    }

    await recordOpsEvent(db, {
      category: 'abuse_pow',
      status: 'ok',
      actorId: actorKey,
      detail: `Solved L${level} micro-PoW (${powVerdict.difficultyBits}b) on ${scope}`,
      metricValue: powVerdict.difficultyBits
    }).catch(() => {});
  }

  // 4. Minimum spacing & chat micro-burst slow-mode check
  const actionScopeKey = `${actorKey}|${scope}${resourceKey ? `|${resourceKey}` : ''}`;
  const actionRow = await db
    .get('SELECT * FROM abuse_action_timestamps WHERE actor_scope_key = ?', [actionScopeKey])
    .catch(() => null);

  const effectiveMinSpacingSec = strictMode
    ? level >= 3 && budget.level3MinSpacingSec
      ? budget.level3MinSpacingSec
      : Number(budget.minSpacingSec || 0)
    : 0;

  if (effectiveMinSpacingSec > 0 && actionRow?.last_action_at) {
    const lastMs = Date.parse(actionRow.last_action_at);
    const elapsedSec = Number.isFinite(lastMs) ? (nowMs - lastMs) / 1000 : Infinity;
    if (elapsedSec < effectiveMinSpacingSec) {
      const waitSec = Math.max(1, Math.ceil(effectiveMinSpacingSec - elapsedSec));
      const strikeRes = await recordAbuseStrike(db, {
        actorKey,
        actorType,
        userId,
        username,
        scope,
        reason: `Minimum spacing (${effectiveMinSpacingSec}s) exceeded for ${budget.label}`,
        applyCooldown: true,
        customCooldownSec: Math.max(waitSec, getBackoffSecondsForStrikes(effectiveStrikes + 1)),
        nowMs
      });
      const finalWait = Math.max(waitSec, strikeRes.retryAfterSec);
      throw new AbuseGuardError(
        `Please wait ${formatCooldownDuration(finalWait)} between ${budget.label} actions.`,
        {
          statusCode: 429,
          retryAfterSec: finalWait,
          cooldownLevel: strikeRes.cooldownLevel,
          strikes: strikeRes.strikes,
          scope,
          code: 'ABUSE_COOLDOWN',
          reason: `Too fast on ${budget.label}`
        }
      );
    }
  }

  // Chat micro-burst slow-mode (> 4 messages in 10s triggers 10s slow-mode)
  const nowSec = Math.floor(nowMs / 1000);
  let nextMicroCount = 1;
  let nextMicroWindowStart = nowSec;
  if (strictMode && budget.microBurstMax && budget.microBurstWindowSec) {
    const prevStart = Number(actionRow?.burst_window_start || 0);
    const prevCount = Number(actionRow?.burst_count || 0);
    if (prevStart > 0 && nowSec - prevStart < budget.microBurstWindowSec) {
      nextMicroWindowStart = prevStart;
      nextMicroCount = prevCount + 1;
      if (nextMicroCount > budget.microBurstMax) {
        const slowSec = Number(budget.microBurstSlowModeSec || 10);
        const strikeRes = await recordAbuseStrike(db, {
          actorKey,
          actorType,
          userId,
          username,
          scope,
          reason: `Chat burst exceeded (${nextMicroCount}/${budget.microBurstMax} in ${budget.microBurstWindowSec}s)`,
          applyCooldown: true,
          customCooldownSec: slowSec,
          nowMs
        });
        throw new AbuseGuardError(
          `Slow-mode active — please wait ${formatCooldownDuration(strikeRes.retryAfterSec)} before sending another message.`,
          {
            statusCode: 429,
            retryAfterSec: strikeRes.retryAfterSec,
            cooldownLevel: strikeRes.cooldownLevel,
            strikes: strikeRes.strikes,
            scope,
            code: 'ABUSE_COOLDOWN',
            reason: 'Chat slow-mode triggered'
          }
        );
      }
    }
  }

  // 5. Burst & Sustained Rate Budgets (scaled by Account Trust Ramp & Level 3 Cooling Box)
  const isNewAccount = trust?.tier === 'new';
  let burstLimit = isNewAccount ? budget.newAccountBurstMax || budget.burstMax : budget.burstMax;
  let sustainedLimit = isNewAccount
    ? budget.newAccountSustainedMax || budget.sustainedMax
    : budget.sustainedMax;

  if (strictMode && level >= 3) {
    // Cooling box throttles sustained & burst to 25% quota (minimum 2)
    burstLimit = Math.max(2, Math.floor(burstLimit * 0.25));
    sustainedLimit = Math.max(2, Math.floor(sustainedLimit * 0.25));
  } else if (!strictMode) {
    burstLimit = Math.max(burstLimit * 25, 100);
    sustainedLimit = Math.max(sustainedLimit * 25, 400);
  }

  const bucketSuffix = resourceKey ? `${actorKey}:${resourceKey}` : actorKey;
  const burstRes = await incrementBucket(db, {
    bucketKey: `ab:b:${scope}:${bucketSuffix}`,
    windowSec: budget.burstWindowSec,
    nowMs
  });
  if (burstRes.count > burstLimit) {
    const strikeRes = await recordAbuseStrike(db, {
      actorKey,
      actorType,
      userId,
      username,
      scope,
      reason: `Burst limit exceeded on ${budget.label} (${burstRes.count}/${burstLimit} per ${budget.burstWindowSec}s)`,
      applyCooldown: strictMode,
      nowMs
    });
    const waitSec = Math.max(1, strikeRes.retryAfterSec || burstRes.resetAfterSec);
    throw new AbuseGuardError(
      `Too many ${budget.label} requests. Please wait ${formatCooldownDuration(waitSec)} and try again.`,
      {
        statusCode: 429,
        retryAfterSec: waitSec,
        cooldownLevel: strikeRes.cooldownLevel,
        strikes: strikeRes.strikes,
        scope,
        code: 'ABUSE_COOLDOWN',
        reason: `Burst limit exceeded on ${budget.label}`
      }
    );
  }

  const sustainedRes = await incrementBucket(db, {
    bucketKey: `ab:s:${scope}:${bucketSuffix}`,
    windowSec: budget.sustainedWindowSec,
    nowMs
  });
  if (sustainedRes.count > sustainedLimit) {
    const strikeRes = await recordAbuseStrike(db, {
      actorKey,
      actorType,
      userId,
      username,
      scope,
      reason: `Sustained quota exceeded on ${budget.label} (${sustainedRes.count}/${sustainedLimit})`,
      applyCooldown: strictMode,
      nowMs
    });
    const waitSec = Math.max(1, strikeRes.retryAfterSec || sustainedRes.resetAfterSec);
    throw new AbuseGuardError(
      `Temporary ${budget.label} limit reached. Please wait ${formatCooldownDuration(waitSec)}${
        isNewAccount ? ' (new accounts graduate to higher limits after 24h or enrolling a Passkey)' : ''
      }.`,
      {
        statusCode: 429,
        retryAfterSec: waitSec,
        cooldownLevel: strikeRes.cooldownLevel,
        strikes: strikeRes.strikes,
        scope,
        code: 'ABUSE_COOLDOWN',
        reason: `Sustained limit exceeded on ${budget.label}`
      }
    );
  }

  // 6. Short-window duplicate-content guard (15–30s, gentle 429 without adding abuse strikes)
  const dupWindow = strictMode ? Number(budget.duplicateWindowSec || 0) : 0;
  let recordedDuplicateDigestKey = '';
  if (dupWindow > 0 && duplicatePayload && duplicatePayload.length > 0) {
    const dupCheck = await checkDuplicateContent(db, {
      actorKey,
      scope,
      payloadParts: duplicatePayload,
      windowSec: dupWindow,
      nowMs
    });
    if (dupCheck.duplicate) {
      const waitSec = Math.max(1, Math.min(15, Number(dupCheck.remainingSec || dupWindow)));
      throw new AbuseGuardError(
        `Duplicate ${budget.label} detected. Please wait ${formatCooldownDuration(waitSec)} or change your content.`,
        {
          statusCode: 429,
          retryAfterSec: waitSec,
          cooldownLevel: level,
          strikes: effectiveStrikes,
          scope,
          code: 'DUPLICATE_CONTENT',
          reason: `Duplicate ${budget.label} blocked`
        }
      );
    }
    recordedDuplicateDigestKey = dupCheck.digestKey || '';
  }

  // 7. Record successful action timestamp & micro-burst window
  const nowIso = new Date(nowMs).toISOString();
  await db
    .run(
      `INSERT INTO abuse_action_timestamps (actor_scope_key, last_action_at, burst_count, burst_window_start, updated_at)
       VALUES (?, ?, ?, ?, ?)
       ON CONFLICT(actor_scope_key) DO UPDATE SET
         last_action_at = excluded.last_action_at,
         burst_count = excluded.burst_count,
         burst_window_start = excluded.burst_window_start,
         updated_at = excluded.updated_at`,
      [actionScopeKey.slice(0, 140), nowIso, nextMicroCount, nextMicroWindowStart, nowIso]
    )
    .catch(() => {});

  return {
    allowed: true,
    level,
    strikes: effectiveStrikes,
    trust,
    remainingBurst: Math.max(0, burstLimit - burstRes.count),
    remainingSustained: Math.max(0, sustainedLimit - sustainedRes.count),
    rollbackContext: {
      duplicateDigestKey: recordedDuplicateDigestKey,
      actionScopeKey: actionScopeKey.slice(0, 140),
      previousActionRow: actionRow
        ? {
            last_action_at: actionRow.last_action_at || '',
            burst_count: Number(actionRow.burst_count || 1),
            burst_window_start: Number(actionRow.burst_window_start || 0),
            updated_at: actionRow.updated_at || ''
          }
        : null
    }
  };
}

/**
 * Main guard called before executing any write endpoint on Express or Cloudflare Workers.
 * Enforces user-keyed budgets, dual-key IP Sybil resistance on high-cost routes,
 * Account Trust Ramp, Progressive Cooldowns, Micro-PoW Step-Up, and Duplicate-Content Fingerprinting.
 *
 * @param {DbAdapter} db
 * @param {{
 *   scope: keyof typeof ABUSE_BUDGETS,
 *   user?: any,
 *   req?: any,
 *   actorKeyPrefix?: string,
 *   resourceKey?: string,
 *   duplicatePayload?: string[] | null,
 *   secret?: string,
 *   strict?: boolean,
 *   env?: Record<string, any>,
 *   powDifficultyOverride?: number,
 *   nowMs?: number
 * }} opts
 */
export async function enforceAbuseGuard(
  db,
  {
    scope,
    user = null,
    req = null,
    actorKeyPrefix = 'user',
    resourceKey = '',
    duplicatePayload = null,
    secret = '',
    strict,
    env,
    powDifficultyOverride = 0,
    nowMs = Date.now()
  }
) {
  if (!db) return { allowed: true, level: 0, strikes: 0 };
  const budget = ABUSE_BUDGETS[scope];
  if (!budget) return { allowed: true, level: 0, strikes: 0 };

  const strictMode = isStrictAbuseGuardActive({ strict, env });
  const effectiveSecret =
    secret || env?.ABUSE_GUARD_SECRET || env?.SESSION_SECRET || 'sprayland-abuse-guard-v1';
  const { powToken, powNonce } = extractPowHeaders(req);
  const trust = await computeAccountTrust(db, user, nowMs);

  const cleanPrefix = String(actorKeyPrefix || 'user').trim() || 'user';
  const parentUserKey = user?.id ? `user:${user.id}` : '';
  const primaryUserKey = user?.id ? `${cleanPrefix}:${user.id}` : '';
  const rawIp = extractClientIp(req);
  const ipKey = rawIp ? await hashClientIp(rawIp, effectiveSecret) : '';

  let primaryResult = { allowed: true, level: 0, strikes: 0, trust };
  if (primaryUserKey) {
    primaryResult = await evaluateSingleActorGuard(db, {
      actorKey: primaryUserKey,
      actorType: cleanPrefix === 'user' ? 'user' : 'agent',
      parentUserKey,
      userId: user.id,
      username: user.username || '',
      scope,
      budget,
      resourceKey,
      trust,
      powToken,
      powNonce,
      secret: effectiveSecret,
      strictMode,
      duplicatePayload,
      powDifficultyOverride,
      nowMs
    });
  }

  // Dual-key tracking on unauthenticated or high-cost routes (prevents multi-account IP farming)
  if (ipKey && (!primaryUserKey || budget.dualKeyIp)) {
    const ipBudget = primaryUserKey
      ? {
          ...budget,
          // Slightly wider IP ceiling when sharing NAT/Wi-Fi with authenticated users, still catches Sybil farms
          burstMax: Math.max(budget.burstMax * 2, budget.burstMax + 2),
          newAccountBurstMax: Math.max(budget.burstMax * 2, budget.burstMax + 2),
          sustainedMax: Math.max(budget.sustainedMax * 2, budget.sustainedMax + 5),
          newAccountSustainedMax: Math.max(budget.sustainedMax * 2, budget.sustainedMax + 5),
          minSpacingSec: 0,
          duplicateWindowSec: 0
        }
      : budget;

    await evaluateSingleActorGuard(db, {
      actorKey: ipKey,
      actorType: 'ip',
      userId: user?.id || '',
      username: user?.username || '',
      scope,
      budget: ipBudget,
      resourceKey: '',
      trust: primaryUserKey ? { tier: 'standard', accountAgeHours: 24, hasPasskey: false, hasVerifiedIrl: false } : trust,
      powToken: primaryUserKey ? '' : powToken,
      powNonce: primaryUserKey ? '' : powNonce,
      secret: effectiveSecret,
      strictMode,
      duplicatePayload: primaryUserKey ? null : duplicatePayload,
      powDifficultyOverride,
      nowMs
    });
  }

  return primaryResult;
}

// ─── Level 3 Live Activity Ticker Suppression ────────────────────────────────

/**
 * Returns the set of `user_id`s currently suppressed from the public Live Activity Ticker
 * (Level 3 actors with >= LEVEL3_STRIKE_THRESHOLD effective strikes or active admin ticker mute).
 * @param {DbAdapter} db
 * @param {number} [nowMs]
 * @returns {Promise<Set<string>>}
 */
export async function getTickerSuppressedUserIds(db, nowMs = Date.now()) {
  const out = new Set();
  if (!db) return out;
  const rows = await db
    .all(
      `SELECT user_id, strikes, last_strike_at, manual_mute_until, ticker_suppressed
       FROM abuse_strikes
       WHERE user_id != '' AND (ticker_suppressed = 1 OR strikes >= ? OR manual_mute_until != '')`,
      [LEVEL3_STRIKE_THRESHOLD]
    )
    .catch(() => []);

  for (const row of rows || []) {
    const uid = String(row?.user_id || '').trim();
    if (!uid) continue;
    const effStrikes = computeDecayedStrikes(row, nowMs);
    const muteMs = row?.manual_mute_until ? Date.parse(row.manual_mute_until) : 0;
    const muteActive = Number.isFinite(muteMs) && muteMs > nowMs;
    // Stay suppressed if manually muted or effective strikes >= Level 3 (or explicit ticker_suppressed while >= Level 2)
    if (
      muteActive ||
      effStrikes >= LEVEL3_STRIKE_THRESHOLD ||
      (Number(row?.ticker_suppressed || 0) === 1 && effStrikes >= LEVEL2_STRIKE_THRESHOLD)
    ) {
      out.add(uid);
    }
  }
  return out;
}

// ─── Phase 3: Admin Visibility & Controls ────────────────────────────────────

/**
 * Builds the Admin Panel abuse-guard overview (active throttled actors, strike levels, recent events).
 * @param {DbAdapter} db
 * @param {number} [nowMs]
 */
export async function listAdminAbuseReport(db, nowMs = Date.now()) {
  if (!db) {
    return {
      summary: {
        activeThrottledCount: 0,
        level1Count: 0,
        level2Count: 0,
        level3Count: 0,
        tickerSuppressedCount: 0,
        totalStrikes24h: 0,
        powSolved24h: 0
      },
      actors: [],
      recentEvents: []
    };
  }

  const since24h = new Date(nowMs - 86400 * 1000).toISOString();
  const [rows, strikes24hRow, pow24hRow, events] = await Promise.all([
    db
      .all(
        `SELECT a.*, u.username AS live_username, u.email AS live_email
         FROM abuse_strikes a
         LEFT JOIN users u ON u.id = a.user_id
         ORDER BY a.strikes DESC, a.updated_at DESC
         LIMIT 100`
      )
      .catch(() => []),
    db
      .get(
        `SELECT COUNT(*) AS c FROM ops_events
         WHERE category IN ('rate_limit', 'abuse_escalation') AND created_at >= ?`,
        [since24h]
      )
      .catch(() => ({ c: 0 })),
    db
      .get("SELECT COUNT(*) AS c FROM ops_events WHERE category = 'abuse_pow' AND created_at >= ?", [
        since24h
      ])
      .catch(() => ({ c: 0 })),
    db
      .all(
        `SELECT id, category, status, actor_id, detail, metric_value, created_at
         FROM ops_events
         WHERE category IN ('rate_limit', 'abuse_escalation', 'abuse_pow', 'abuse_admin')
         ORDER BY created_at DESC
         LIMIT 25`
      )
      .catch(() => [])
  ]);

  let activeThrottledCount = 0;
  let level1Count = 0;
  let level2Count = 0;
  let level3Count = 0;
  let tickerSuppressedCount = 0;

  const actors = (rows || []).map((row) => {
    const effectiveStrikes = computeDecayedStrikes(row, nowMs);
    const muteMs = row.manual_mute_until ? Date.parse(row.manual_mute_until) : 0;
    const manualMuteActive = Number.isFinite(muteMs) && muteMs > nowMs;
    const autoCooldownRemainingSec = computeEffectiveAutoCooldownSec(row, nowMs);
    const cooldownRemainingSec = Math.max(
      autoCooldownRemainingSec,
      manualMuteActive ? Math.ceil((muteMs - nowMs) / 1000) : 0
    );
    const level = resolveCooldownLevel(effectiveStrikes, manualMuteActive);
    const tickerSuppressed =
      manualMuteActive ||
      effectiveStrikes >= LEVEL3_STRIKE_THRESHOLD ||
      (Number(row.ticker_suppressed || 0) === 1 && effectiveStrikes >= LEVEL2_STRIKE_THRESHOLD);

    if (cooldownRemainingSec > 0 || level >= 2) activeThrottledCount += 1;
    if (level === 1) level1Count += 1;
    if (level === 2) level2Count += 1;
    if (level >= 3) level3Count += 1;
    if (tickerSuppressed) tickerSuppressedCount += 1;

    return {
      actorKey: row.actor_key,
      actorType: row.actor_type || 'user',
      userId: row.user_id || '',
      username: row.live_username || row.username || '',
      email: row.live_email || '',
      storedStrikes: Number(row.strikes || 0),
      effectiveStrikes,
      totalViolations: Number(row.total_violations || 0),
      level,
      cooldownRemainingSec,
      cooldownUntil: row.cooldown_until || '',
      manualMuteActive,
      manualMuteUntil: row.manual_mute_until || '',
      tickerSuppressed,
      lastScope: row.last_scope || '',
      lastReason: row.last_reason || '',
      lastStrikeAt: row.last_strike_at || '',
      adminNote: row.admin_note || '',
      updatedAt: row.updated_at || ''
    };
  });

  return {
    summary: {
      activeThrottledCount,
      level1Count,
      level2Count,
      level3Count,
      tickerSuppressedCount,
      totalStrikes24h: Number(strikes24hRow?.c || 0),
      powSolved24h: Number(pow24hRow?.c || 0)
    },
    actors,
    recentEvents: (events || []).map((e) => ({
      id: e.id,
      category: e.category,
      status: e.status,
      actorId: e.actor_id,
      detail: e.detail,
      metricValue: Number(e.metric_value || 0),
      createdAt: e.created_at
    }))
  };
}

/**
 * Admin one-click clear: resets strikes, active cooldown, manual mute, and ticker suppression.
 * @param {DbAdapter} db
 * @param {{ actorKey: string, adminUser?: any, note?: string, nowMs?: number }} opts
 */
export async function adminClearAbuseActor(
  db,
  { actorKey, adminUser = null, note = 'Cleared by administrator', nowMs = Date.now() }
) {
  const cleanKey = String(actorKey || '').trim();
  if (!cleanKey) {
    throw new AbuseGuardError('actorKey is required.', { statusCode: 400, code: 'BAD_REQUEST' });
  }
  const nowIso = new Date(nowMs).toISOString();
  await Promise.all([
    db.run(
      `UPDATE abuse_strikes
       SET strikes = 0,
           cooldown_until = '',
           manual_mute_until = '',
           ticker_suppressed = 0,
           admin_note = ?,
           updated_at = ?
       WHERE actor_key = ?`,
      [String(note || '').slice(0, 200), nowIso, cleanKey]
    ),
    db
      .run('DELETE FROM abuse_action_timestamps WHERE actor_scope_key LIKE ?', [`${cleanKey}|%`])
      .catch(() => {}),
    db
      .run('DELETE FROM api_rate_limits WHERE bucket_key LIKE ?', [`ab:%:${cleanKey}%`])
      .catch(() => {}),
    db
      .run('DELETE FROM abuse_content_hashes WHERE actor_key = ?', [cleanKey])
      .catch(() => {})
  ]);

  await recordOpsEvent(db, {
    category: 'abuse_admin',
    status: 'ok',
    actorId: cleanKey,
    detail: `Admin ${adminUser?.email || adminUser?.id || 'admin'} cleared strikes: ${String(note || '').slice(0, 120)}`,
    metricValue: 0
  }).catch(() => {});

  return { ok: true, actorKey: cleanKey, clearedAt: nowIso };
}

/**
 * Admin one-click mute / cooling box: puts actor into Level 3 cooling box + optional ticker suppression.
 * @param {DbAdapter} db
 * @param {{
 *   actorKey: string,
 *   adminUser?: any,
 *   durationHours?: number,
 *   suppressTicker?: boolean,
 *   addStrikes?: number,
 *   note?: string,
 *   nowMs?: number
 * }} opts
 */
export async function adminMuteAbuseActor(
  db,
  {
    actorKey,
    adminUser = null,
    durationHours = 24,
    suppressTicker = true,
    addStrikes = LEVEL3_STRIKE_THRESHOLD,
    note = 'Placed in cooling box by administrator',
    nowMs = Date.now()
  }
) {
  const cleanKey = String(actorKey || '').trim();
  if (!cleanKey) {
    throw new AbuseGuardError('actorKey is required.', { statusCode: 400, code: 'BAD_REQUEST' });
  }
  const hrs = Math.max(1, Math.min(720, Number(durationHours || 24)));
  const muteUntilIso = new Date(nowMs + hrs * 3600 * 1000).toISOString();
  const nowIso = new Date(nowMs).toISOString();
  const isUserKey = cleanKey.startsWith('user:');
  const userId = isUserKey ? cleanKey.slice(5) : '';
  const strikesToSet = Math.max(
    LEVEL3_STRIKE_THRESHOLD,
    Math.min(MAX_STORED_STRIKES, Number(addStrikes || LEVEL3_STRIKE_THRESHOLD))
  );

  await db.run(
    `INSERT INTO abuse_strikes (
       actor_key, actor_type, user_id, username, strikes, total_violations,
       last_strike_at, cooldown_until, last_reason, last_scope,
       manual_mute_until, ticker_suppressed, admin_note, updated_at
     ) VALUES (?, ?, ?, '', ?, 1, ?, ?, ?, 'admin_mute', ?, ?, ?, ?)
     ON CONFLICT(actor_key) DO UPDATE SET
       strikes = MAX(abuse_strikes.strikes, excluded.strikes),
       last_strike_at = excluded.last_strike_at,
       cooldown_until = excluded.cooldown_until,
       last_reason = excluded.last_reason,
       last_scope = 'admin_mute',
       manual_mute_until = excluded.manual_mute_until,
       ticker_suppressed = excluded.ticker_suppressed,
       admin_note = excluded.admin_note,
       updated_at = excluded.updated_at`,
    [
      cleanKey,
      isUserKey ? 'user' : 'ip',
      userId,
      strikesToSet,
      nowIso,
      muteUntilIso,
      String(note || 'Admin cooling box').slice(0, 240),
      muteUntilIso,
      suppressTicker ? 1 : 0,
      String(note || '').slice(0, 200),
      nowIso
    ]
  );

  await recordOpsEvent(db, {
    category: 'abuse_admin',
    status: 'warn',
    actorId: cleanKey,
    detail: `Admin ${adminUser?.email || adminUser?.id || 'admin'} muted ${cleanKey} for ${hrs}h (tickerSuppressed=${Boolean(suppressTicker)})`,
    metricValue: hrs
  }).catch(() => {});

  return {
    ok: true,
    actorKey: cleanKey,
    manualMuteUntil: muteUntilIso,
    tickerSuppressed: Boolean(suppressTicker)
  };
}

/**
 * Maintenance pruning called by Cloudflare Worker cron (`scheduled`) to keep D1 compact.
 * @param {DbAdapter} db
 * @param {number} [nowMs]
 */
export async function pruneExpiredAbuseRecords(db, nowMs = Date.now()) {
  if (!db) return { pruned: 0 };
  const nowIso = new Date(nowMs).toISOString();
  const oldBucketCutSec = Math.floor((nowMs - 48 * 3600 * 1000) / 1000);
  await Promise.all([
    db.run('DELETE FROM abuse_content_hashes WHERE expires_at <= ?', [nowIso]).catch(() => {}),
    db.run('DELETE FROM abuse_pow_used WHERE expires_at <= ?', [nowIso]).catch(() => {}),
    db.run('DELETE FROM api_rate_limits WHERE window_start < ?', [oldBucketCutSec]).catch(() => {})
  ]);
  return { ok: true, prunedAt: nowIso };
}
