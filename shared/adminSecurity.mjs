// @ts-check
/**
 * Shared industry-grade security primitives for the SPRAY.LAND God-Mode Admin Portal
 * (`admin.spray.land`, `/api/admin/v2/*`, and `/api/admin/mcp`).
 *
 * Zero Node-only imports: runs identically on Cloudflare Workers (D1) and Node (SQLite).
 *
 * Defense-in-depth layers provided:
 *  1. Hard Zero-Exposure Column Denylist (physically scrubs wallet secrets, challenges, private keys)
 *  2. Fine-grained 6-role RBAC matrix with JIT expiration support
 *  3. Cryptographic Cloudflare Access RS256 JWT verification (cached JWKS + key-rotation retry)
 *  4. Passkey Step-Up elevation sessions (SHA-256 hashed opaque tokens, 10-minute TTL)
 *  5. Tamper-evident SHA-256 hash-chained `admin_audit_log` + integrity verifier
 *  6. Unified `user_action_events` recorder + optional Cloudflare Basin Pipelines NDJSON flush hook
 *  7. Formula-injection-hardened CSV serializer for admin exports
 */

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

export const ADMIN_SCHEMA_VERSION = 'sprayland.admin.v1';
export const ADMIN_STEP_UP_TTL_MS = 10 * 60 * 1000;
export const ADMIN_ACTION_RETENTION_DAYS = 30;
const JWKS_DEFAULT_TTL_MS = 10 * 60 * 1000;
const JWT_CLOCK_SKEW_SEC = 60;

/** @type {Readonly<Record<string, { slug: string, label: string, description: string, rank: number, permissions: readonly string[] }>>} */
export const ADMIN_ROLE_DEFINITIONS = Object.freeze({
  super_admin: {
    slug: 'super_admin',
    label: 'Super Admin (God Mode)',
    description:
      'Full platform control including RBAC management, kill switches, destructive actions, and step-up PII exports.',
    rank: 100,
    permissions: Object.freeze(['*'])
  },
  ops_admin: {
    slug: 'ops_admin',
    label: 'Operations Admin',
    description:
      'Operational telemetry, moderation, land freeze/OG cache purge, stuck queue rescue, R2 offload, and kill switches.',
    rank: 80,
    permissions: Object.freeze([
      'admin:read',
      'admin:users:read',
      'admin:lands:read',
      'admin:lands:write',
      'admin:moderate',
      'admin:queue:rescue',
      'admin:media:offload',
      'admin:agents:read',
      'admin:ux_agents:read',
      'admin:ux_agents:kill_switch',
      'admin:actions:read',
      'admin:schema:read',
      'admin:audit:read',
      'admin:ops_mcp:read',
      'admin:flags:kill_switch'
    ])
  },
  feature_manager: {
    slug: 'feature_manager',
    label: 'Feature Manager',
    description: 'Manages user feature groups, dynamic cohorts, and progressive rollouts.',
    rank: 60,
    permissions: Object.freeze([
      'admin:read',
      'admin:users:read',
      'admin:actions:read',
      'admin:flags:read',
      'admin:flags:write',
      'admin:groups:write'
    ])
  },
  trust_safety: {
    slug: 'trust_safety',
    label: 'Trust & Safety',
    description: 'Moderation of sculptures, abuse strikes, 24h mutes, cooldown clearing, and land freezing.',
    rank: 55,
    permissions: Object.freeze([
      'admin:read',
      'admin:users:read',
      'admin:lands:read',
      'admin:lands:write',
      'admin:moderate',
      'admin:agents:read',
      'admin:ux_agents:read',
      'admin:actions:read',
      'admin:audit:read'
    ])
  },
  analyst_readonly: {
    slug: 'analyst_readonly',
    label: 'Analyst (Read-Only)',
    description:
      'Read-only access to aggregate stats, schema inventory, redacted user/action streams, and Ops MCP queries.',
    rank: 40,
    permissions: Object.freeze([
      'admin:read',
      'admin:users:read_redacted',
      'admin:lands:read',
      'admin:agents:read',
      'admin:ux_agents:read',
      'admin:actions:read',
      'admin:schema:read',
      'admin:ops_mcp:read'
    ])
  },
  support_agent: {
    slug: 'support_agent',
    label: 'Support Agent',
    description: 'Single-user lookup, cooldown clearing, and stuck pending signature request rescue.',
    rank: 30,
    permissions: Object.freeze([
      'admin:read',
      'admin:users:read',
      'admin:lands:read',
      'admin:moderate:clear',
      'admin:queue:rescue',
      'admin:actions:read'
    ])
  }
});

export const VALID_ADMIN_ROLE_SLUGS = Object.freeze(Object.keys(ADMIN_ROLE_DEFINITIONS));

/**
 * Columns that MUST NEVER be exposed in any admin API response, query preview, audit snapshot,
 * or export file — even to a `super_admin`.
 */
export const ADMIN_FORBIDDEN_COLUMNS = Object.freeze(
  new Set([
    'encrypted_wallet_json',
    'encryptedwalletjson',
    'challenge',
    'challenge_nonce',
    'vapid_private_key',
    'private_key',
    'private_key_pem',
    'private_key_jwk',
    'privatekey',
    'session_secret',
    'wallet_encryption_key',
    'pin_master_kek',
    'pinata_jwt',
    'oauth_token',
    'access_token',
    'refresh_token',
    'password',
    'password_hash',
    'api_secret',
    'client_secret',
    'token_hash',
    'room_key_secret',
    'wrapped_key',
    'auth_secret',
    'p256dh',
    'push_auth'
  ])
);

const FORBIDDEN_COL_SUBSTRINGS = [
  'encrypted_wallet',
  'private_key',
  'password_hash',
  'session_secret',
  'client_secret',
  'oauth_token',
  'refresh_token',
  'token_hash',
  'secret_hash'
];

/**
 * Checks whether a column/property name belongs to the zero-exposure secret vault denylist.
 * @param {string} key
 */
export function isForbiddenAdminColumn(key) {
  const norm = String(key || '').trim().toLowerCase();
  if (!norm) return false;
  if (ADMIN_FORBIDDEN_COLUMNS.has(norm)) return true;
  for (const sub of FORBIDDEN_COL_SUBSTRINGS) {
    if (norm.includes(sub)) return true;
  }
  return false;
}

/**
 * Recursively strips all forbidden secret columns from objects/arrays (cycle-safe).
 * @param {any} input
 * @param {number} [maxDepth]
 */
export function scrubForbiddenAdminFields(input, maxDepth = 8) {
  const seen = new WeakSet();
  /** @param {any} val @param {number} depth */
  function walk(val, depth) {
    if (val === null || val === undefined || typeof val !== 'object') return val;
    if (depth > maxDepth) return '[truncated]';
    if (seen.has(val)) return '[circular]';
    seen.add(val);
    if (Array.isArray(val)) {
      return val.map((item) => walk(item, depth + 1));
    }
    /** @type {Record<string, any>} */
    const out = {};
    for (const [k, v] of Object.entries(val)) {
      if (isForbiddenAdminColumn(k)) continue;
      out[k] = walk(v, depth + 1);
    }
    return out;
  }
  return walk(input, 0);
}

/**
 * Redacts an email address while preserving domain for analytical grouping (`m***@example.com`).
 * @param {string} email
 */
export function redactEmail(email) {
  const clean = String(email || '').trim();
  const at = clean.indexOf('@');
  if (at <= 0) return clean ? '***' : '';
  const local = clean.slice(0, at);
  const domain = clean.slice(at + 1);
  return `${local.slice(0, Math.min(2, local.length))}***@${domain}`;
}

/**
 * Redacts an EVM wallet address (`0x1234…abcd`).
 * @param {string} addr
 */
export function redactWallet(addr) {
  const clean = String(addr || '').trim();
  if (clean.length < 12) return clean;
  return `${clean.slice(0, 6)}…${clean.slice(-4)}`;
}

/**
 * Neutralizes spreadsheet formula injection (`=`, `+`, `-`, `@`, tab, CR) and quotes RFC 4180 CSV cells.
 * @param {any} raw
 */
export function escapeCsvFormulaCell(raw) {
  if (raw === null || raw === undefined) return '';
  let str = typeof raw === 'object' ? JSON.stringify(scrubForbiddenAdminFields(raw)) : String(raw);
  if (/^[=+\-@\t\r]/.test(str)) {
    str = `'${str}`;
  }
  if (/[",\r\n]/.test(str)) {
    return `"${str.replace(/"/g, '""')}"`;
  }
  return str;
}

/**
 * Serializes row objects into a formula-injection-hardened CSV string, dropping forbidden columns.
 * @param {Record<string, any>[]} rows
 * @param {string[]} [columns]
 */
export function rowsToSafeCsv(rows, columns = []) {
  const list = Array.isArray(rows) ? rows : [];
  const rawCols =
    Array.isArray(columns) && columns.length > 0
      ? columns
      : list.length > 0
        ? Object.keys(list[0])
        : [];
  const safeCols = rawCols.filter((c) => !isForbiddenAdminColumn(c));
  if (safeCols.length === 0) return '';
  const lines = [safeCols.map(escapeCsvFormulaCell).join(',')];
  for (const row of list) {
    lines.push(safeCols.map((c) => escapeCsvFormulaCell(row?.[c])).join(','));
  }
  return `${lines.join('\n')}\n`;
}

/**
 * @param {Uint8Array} bytes
 */
function bytesToHex(bytes) {
  let out = '';
  for (let i = 0; i < bytes.length; i += 1) {
    out += bytes[i].toString(16).padStart(2, '0');
  }
  return out;
}

/**
 * @param {Uint8Array} bytes
 */
function bytesToBase64Url(bytes) {
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) {
    bin += String.fromCharCode(bytes[i]);
  }
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

/**
 * @param {string} b64url
 */
function base64UrlToBytes(b64url) {
  const norm = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  const pad = norm.length % 4 === 0 ? '' : '='.repeat(4 - (norm.length % 4));
  const bin = atob(norm + pad);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) {
    out[i] = bin.charCodeAt(i);
  }
  return out;
}

/**
 * @param {string} text
 * @returns {Promise<string>}
 */
export async function sha256Hex(text) {
  const data = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', data);
  return bytesToHex(new Uint8Array(digest));
}

/**
 * Hashes a client IP address with a salt so audit logs remain correlatable without storing raw IPs.
 * @param {string} ip
 * @param {string} [salt]
 */
export async function hashClientIp(ip, salt = 'sprayland-admin-audit-v1') {
  const clean = String(ip || '').trim();
  if (!clean) return '';
  const hex = await sha256Hex(`${salt}:${clean}`);
  return hex.slice(0, 24);
}

/**
 * Normalizes a Cloudflare Access team domain (`myteam` or `https://myteam.cloudflareaccess.com`)
 * into its canonical issuer origin `https://myteam.cloudflareaccess.com`.
 * @param {string} raw
 */
export function normalizeCloudflareAccessIssuer(raw) {
  const clean = String(raw || '').trim().toLowerCase().replace(/\/+$/, '');
  if (!clean) return '';
  if (clean.startsWith('https://')) {
    return clean;
  }
  if (clean.includes('.')) {
    return `https://${clean}`;
  }
  return `https://${clean}.cloudflareaccess.com`;
}

/** @type {Map<string, { keys: any[], fetchedAt: number }>} */
const jwksCache = new Map();

/**
 * Clears cached Cloudflare Access JWKS (useful in tests or after emergency key rotation).
 */
export function clearCloudflareAccessJwksCache() {
  jwksCache.clear();
}

/**
 * Fetches and caches the Cloudflare Access JWKS document for `issuer`.
 * @param {string} issuer
 * @param {{ fetchImpl?: typeof fetch, ttlMs?: number, forceRefresh?: boolean }} [opts]
 */
async function loadAccessJwks(issuer, { fetchImpl = globalThis.fetch, ttlMs = JWKS_DEFAULT_TTL_MS, forceRefresh = false } = {}) {
  const now = Date.now();
  const cached = jwksCache.get(issuer);
  if (!forceRefresh && cached && now - cached.fetchedAt < ttlMs) {
    return cached.keys;
  }
  if (typeof fetchImpl !== 'function') {
    throw new Error('fetch is unavailable for Cloudflare Access JWKS lookup');
  }
  const res = await fetchImpl(`${issuer}/cdn-cgi/access/certs`, {
    method: 'GET',
    headers: { Accept: 'application/json' }
  });
  if (!res.ok) {
    throw new Error(`Cloudflare Access JWKS fetch failed (HTTP ${res.status})`);
  }
  const body = await res.json();
  const keys = Array.isArray(body?.keys) ? body.keys : [];
  jwksCache.set(issuer, { keys, fetchedAt: now });
  return keys;
}

/**
 * Cryptographically verifies a Cloudflare Access `Cf-Access-Jwt-Assertion` JWT using RS256.
 * Fails closed on missing token, unsupported alg, invalid signature, expired/not-yet-valid token,
 * mismatched issuer, or mismatched `aud` claim.
 *
 * @param {string} jwtToken
 * @param {{
 *   teamDomain?: string,
 *   audience?: string | string[],
 *   fetchImpl?: typeof fetch,
 *   nowSec?: number,
 *   jwksCacheTtlMs?: number,
 *   staticJwks?: any[] | null
 * }} opts
 */
export async function verifyCloudflareAccessJwt(
  jwtToken,
  {
    teamDomain = '',
    audience = '',
    fetchImpl = globalThis.fetch,
    nowSec = Math.floor(Date.now() / 1000),
    jwksCacheTtlMs = JWKS_DEFAULT_TTL_MS,
    staticJwks = null
  } = {}
) {
  const token = String(jwtToken || '').trim();
  const issuer = normalizeCloudflareAccessIssuer(teamDomain);
  const expectedAuds = (Array.isArray(audience) ? audience : String(audience || '').split(','))
    .map((a) => String(a || '').trim())
    .filter(Boolean);

  if (!issuer || expectedAuds.length === 0) {
    return { valid: false, reason: 'access_not_configured' };
  }
  if (!token) {
    return { valid: false, reason: 'missing_assertion' };
  }
  const parts = token.split('.');
  if (parts.length !== 3 || !parts[0] || !parts[1] || !parts[2]) {
    return { valid: false, reason: 'malformed_jwt' };
  }

  let header;
  let claims;
  try {
    header = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[0])));
    claims = JSON.parse(new TextDecoder().decode(base64UrlToBytes(parts[1])));
  } catch {
    return { valid: false, reason: 'invalid_jwt_encoding' };
  }

  if (!header || header.alg !== 'RS256') {
    return { valid: false, reason: 'unsupported_alg' };
  }

  const tokenIss = String(claims?.iss || '').trim().toLowerCase().replace(/\/+$/, '');
  if (tokenIss !== issuer) {
    return { valid: false, reason: 'issuer_mismatch' };
  }

  const tokenAuds = Array.isArray(claims?.aud)
    ? claims.aud.map((a) => String(a || '').trim())
    : claims?.aud
      ? [String(claims.aud).trim()]
      : [];
  const audMatched = tokenAuds.some((a) => expectedAuds.includes(a));
  if (!audMatched) {
    return { valid: false, reason: 'audience_mismatch' };
  }

  const exp = Number(claims?.exp);
  if (!Number.isFinite(exp) || exp + JWT_CLOCK_SKEW_SEC < nowSec) {
    return { valid: false, reason: 'token_expired' };
  }
  if (claims?.nbf !== undefined) {
    const nbf = Number(claims.nbf);
    if (!Number.isFinite(nbf) || nbf - JWT_CLOCK_SKEW_SEC > nowSec) {
      return { valid: false, reason: 'token_not_yet_valid' };
    }
  }

  const kid = String(header.kid || '').trim();
  const findCandidates = (keys) => {
    const rsaKeys = (keys || []).filter((k) => k && k.kty === 'RSA');
    if (kid) {
      const exact = rsaKeys.filter((k) => String(k.kid || '') === kid);
      if (exact.length > 0) return exact;
    }
    return rsaKeys;
  };

  let keys;
  try {
    keys = Array.isArray(staticJwks)
      ? staticJwks
      : await loadAccessJwks(issuer, { fetchImpl, ttlMs: jwksCacheTtlMs });
  } catch {
    return { valid: false, reason: 'jwks_fetch_failed' };
  }

  let candidates = findCandidates(keys);
  if (!Array.isArray(staticJwks) && kid && !candidates.some((k) => String(k.kid || '') === kid)) {
    try {
      keys = await loadAccessJwks(issuer, {
        fetchImpl,
        ttlMs: jwksCacheTtlMs,
        forceRefresh: true
      });
      candidates = findCandidates(keys);
    } catch {
      return { valid: false, reason: 'jwks_refresh_failed' };
    }
  }
  if (candidates.length === 0) {
    return { valid: false, reason: 'no_matching_jwk' };
  }

  const signingInput = new TextEncoder().encode(`${parts[0]}.${parts[1]}`);
  let sigBytes;
  try {
    sigBytes = base64UrlToBytes(parts[2]);
  } catch {
    return { valid: false, reason: 'invalid_signature_encoding' };
  }

  let verified = false;
  for (const jwk of candidates) {
    try {
      const key = await crypto.subtle.importKey(
        'jwk',
        jwk,
        { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' },
        false,
        ['verify']
      );
      const ok = await crypto.subtle.verify('RSASSA-PKCS1-v1_5', key, sigBytes, signingInput);
      if (ok) {
        verified = true;
        break;
      }
    } catch {
      // try next candidate key
    }
  }

  if (!verified) {
    return { valid: false, reason: 'signature_invalid' };
  }

  const email = String(claims?.email || '').trim().toLowerCase();
  const commonName = String(claims?.common_name || '').trim();
  const isServiceToken = Boolean(commonName && (!email || email.startsWith('non_identity@')));

  return {
    valid: true,
    email,
    sub: String(claims?.sub || '').trim(),
    commonName,
    isServiceToken,
    identityNonce: String(claims?.identity_nonce || '').trim(),
    iat: Number(claims?.iat || 0),
    exp,
    claims
  };
}

/**
 * Checks whether a permission set satisfies `required`.
 * @param {readonly string[] | Set<string>} permissions
 * @param {string} required
 */
export function hasAdminPermission(permissions, required) {
  if (!required) return true;
  const set = permissions instanceof Set ? permissions : new Set(permissions || []);
  if (set.has('*')) return true;
  if (set.has(required)) return true;
  if (required === 'admin:moderate:clear' && set.has('admin:moderate')) return true;
  if (required === 'admin:users:read_redacted' && set.has('admin:users:read')) return true;
  return false;
}

/**
 * Computes effective RBAC roles & permissions for a user row.
 * Gracefully supports DBs where `admin_role_assignments` has not yet been seeded during unit tests.
 * @param {DbAdapter} db
 * @param {any} user
 * @param {{ adminEmails?: string[] }} [cfg]
 */
export async function resolveUserAdminRoles(db, user, cfg = {}) {
  if (!user?.id) {
    return { isAdmin: false, roles: [], primaryRole: '', permissions: [], assignments: [] };
  }
  const nowIso = new Date().toISOString();
  const emailLower = String(user.email || '').trim().toLowerCase();
  const envAllowlist = Array.isArray(cfg?.adminEmails) ? cfg.adminEmails : [];
  const inEnvAllowlist = Boolean(emailLower && envAllowlist.includes(emailLower));

  /** @type {any[]} */
  let activeAssignments = [];
  let rbacTablePresent = true;
  try {
    const rows = await db.all(
      `SELECT id, user_id, role_slug, granted_by, reason, expires_at, created_at
       FROM admin_role_assignments
       WHERE user_id = ?
         AND (revoked_at IS NULL OR revoked_at = '')
         AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
       ORDER BY created_at ASC`,
      [user.id, nowIso]
    );
    activeAssignments = Array.isArray(rows) ? rows : [];
  } catch {
    rbacTablePresent = false;
  }

  /** @type {Set<string>} */
  const roleSet = new Set();
  for (const row of activeAssignments) {
    const slug = String(row.role_slug || '').trim();
    if (ADMIN_ROLE_DEFINITIONS[slug]) {
      roleSet.add(slug);
    }
  }
  if (inEnvAllowlist) {
    roleSet.add('super_admin');
  } else if (Number(user.is_admin) === 1 && !rbacTablePresent) {
    roleSet.add('super_admin');
  } else if (
    Number(user.is_admin) === 1 &&
    activeAssignments.length === 0 &&
    emailLower !== 'admin@graffiland.local'
  ) {
    // Also preserve legacy non-dev `users.is_admin = 1` row if migration ran before first login
    // (unless explicitly revoked in admin_role_assignments).
    let wasRevoked = false;
    try {
      const rev = await db.get(
        `SELECT id FROM admin_role_assignments
         WHERE user_id = ? AND role_slug = 'super_admin' AND revoked_at != ''
         LIMIT 1`,
        [user.id]
      );
      wasRevoked = Boolean(rev);
    } catch {
      wasRevoked = false;
    }
    if (!wasRevoked) {
      roleSet.add('super_admin');
    }
  }

  const roles = [...roleSet].sort(
    (a, b) => (ADMIN_ROLE_DEFINITIONS[b]?.rank || 0) - (ADMIN_ROLE_DEFINITIONS[a]?.rank || 0)
  );
  const permSet = new Set();
  for (const slug of roles) {
    const def = ADMIN_ROLE_DEFINITIONS[slug];
    if (!def) continue;
    for (const p of def.permissions) permSet.add(p);
  }

  return {
    isAdmin: roles.length > 0,
    roles,
    primaryRole: roles[0] || '',
    permissions: [...permSet],
    assignments: activeAssignments.map((a) => ({
      id: a.id,
      roleSlug: a.role_slug,
      label: ADMIN_ROLE_DEFINITIONS[a.role_slug]?.label || a.role_slug,
      grantedBy: a.granted_by || '',
      reason: a.reason || '',
      expiresAt: a.expires_at || '',
      createdAt: a.created_at || ''
    })),
    inEnvAllowlist
  };
}

/**
 * Checks if a user should keep `users.is_admin = 1` on Google OAuth re-login (never strips an
 * active RBAC `super_admin` when `ADMIN_EMAILS` env var is unset or rotating).
 * @param {DbAdapter} db
 * @param {string} userId
 * @param {string} email
 * @param {string[]} adminEmails
 */
export async function computeEffectiveIsAdminFlag(db, userId, email, adminEmails = []) {
  const emailLower = String(email || '').trim().toLowerCase();
  if (emailLower && adminEmails.includes(emailLower)) return 1;
  if (!userId) return 0;
  try {
    const nowIso = new Date().toISOString();
    const row = await db.get(
      `SELECT id FROM admin_role_assignments
       WHERE user_id = ?
         AND (revoked_at IS NULL OR revoked_at = '')
         AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)
       LIMIT 1`,
      [userId, nowIso]
    );
    return row ? 1 : 0;
  } catch {
    return 0;
  }
}

/**
 * Issues a short-lived opaque Passkey step-up elevation token (only SHA-256 hash stored in D1).
 * @param {DbAdapter} db
 * @param {{ userId: string, credentialId?: string, scope?: string, ttlMs?: number }} opts
 */
export async function createAdminStepUpSession(
  db,
  { userId, credentialId = '', scope = 'elevated', ttlMs = ADMIN_STEP_UP_TTL_MS }
) {
  const rawBytes = new Uint8Array(32);
  crypto.getRandomValues(rawBytes);
  const token = `stp_${bytesToBase64Url(rawBytes)}`;
  const tokenHash = await sha256Hex(token);
  const id = `stepup_${crypto.randomUUID()}`;
  const nowMs = Date.now();
  const safeTtl = Math.max(30_000, Math.min(30 * 60 * 1000, Number(ttlMs) || ADMIN_STEP_UP_TTL_MS));
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = new Date(nowMs + safeTtl).toISOString();

  await db.run(
    `INSERT INTO admin_step_up_sessions (id, token_hash, user_id, credential_id, scope, expires_at, revoked_at, created_at)
     VALUES (?, ?, ?, ?, ?, ?, '', ?)`,
    [id, tokenHash, String(userId), String(credentialId || ''), String(scope || 'elevated'), expiresAt, createdAt]
  );

  return {
    id,
    token,
    scope: String(scope || 'elevated'),
    credentialId: String(credentialId || ''),
    createdAt,
    expiresAt,
    ttlSec: Math.round(safeTtl / 1000)
  };
}

/**
 * Validates an `X-Admin-Step-Up` header token for the authenticated admin user.
 * @param {DbAdapter} db
 * @param {{ userId: string, token: string }} opts
 */
export async function verifyAdminStepUpToken(db, { userId, token }) {
  const clean = String(token || '').trim();
  if (!userId || !clean || !clean.startsWith('stp_')) {
    return { valid: false, reason: 'missing_step_up' };
  }
  const tokenHash = await sha256Hex(clean);
  let row = null;
  try {
    row = await db.get(
      `SELECT id, user_id, credential_id, scope, expires_at, revoked_at, created_at
       FROM admin_step_up_sessions
       WHERE token_hash = ? AND user_id = ?
       LIMIT 1`,
      [tokenHash, String(userId)]
    );
  } catch {
    return { valid: false, reason: 'step_up_unavailable' };
  }
  if (!row) return { valid: false, reason: 'invalid_step_up' };
  if (row.revoked_at) return { valid: false, reason: 'revoked_step_up' };
  const expMs = Date.parse(String(row.expires_at || ''));
  const nowMs = Date.now();
  if (!Number.isFinite(expMs) || expMs <= nowMs) {
    return { valid: false, reason: 'expired_step_up' };
  }
  return {
    valid: true,
    id: row.id,
    credentialId: row.credential_id || '',
    scope: row.scope || 'elevated',
    expiresAt: row.expires_at,
    remainingSec: Math.max(0, Math.floor((expMs - nowMs) / 1000))
  };
}

/**
 * Revokes an active Passkey step-up token immediately.
 * @param {DbAdapter} db
 * @param {{ userId: string, token: string }} opts
 */
export async function revokeAdminStepUpSession(db, { userId, token }) {
  const clean = String(token || '').trim();
  if (!userId || !clean) return { revoked: false };
  const tokenHash = await sha256Hex(clean);
  const nowIso = new Date().toISOString();
  const res = await db.run(
    `UPDATE admin_step_up_sessions SET revoked_at = ? WHERE token_hash = ? AND user_id = ? AND revoked_at = ''`,
    [nowIso, tokenHash, String(userId)]
  );
  const changes = Number(res?.changes ?? res?.meta?.changes ?? 0);
  return { revoked: changes > 0 };
}

/**
 * Computes canonical deterministic SHA-256 hash for an `admin_audit_log` row.
 * @param {Record<string, any>} row
 */
export async function computeAuditEntryHash(row) {
  const payload = [
    String(row.seq ?? 0),
    String(row.prev_hash || 'GENESIS'),
    String(row.created_at || ''),
    String(row.actor_user_id || ''),
    String(row.actor_email || ''),
    String(row.actor_type || 'human'),
    String(row.actor_role || ''),
    String(row.access_mode || 'session'),
    String(row.step_up_id || ''),
    String(row.action || ''),
    String(row.target_type || ''),
    String(row.target_id || ''),
    String(row.reason || ''),
    String(row.status || 'ok'),
    String(Number(row.row_count || 0)),
    String(row.before_json || ''),
    String(row.after_json || ''),
    String(row.meta_json || '{}')
  ].join('|');
  return sha256Hex(payload);
}

/**
 * Safely JSON-serializes a value after scrubbing forbidden columns and truncating oversized blobs.
 * @param {any} val
 * @param {number} [maxChars]
 */
function safeAuditJson(val, maxChars = 4096) {
  if (val === undefined || val === null || val === '') return '';
  try {
    const scrubbed = scrubForbiddenAdminFields(val);
    const json = JSON.stringify(scrubbed);
    if (json.length <= maxChars) return json;
    return JSON.stringify({ _truncated: true, preview: json.slice(0, maxChars - 64) });
  } catch {
    return '';
  }
}

/**
 * Appends a tamper-evident SHA-256 hash-chained record into `admin_audit_log`.
 * @param {DbAdapter} db
 * @param {{
 *   actorUserId?: string,
 *   actorEmail?: string,
 *   actorType?: string,
 *   actorRole?: string,
 *   accessMode?: string,
 *   stepUpId?: string,
 *   action: string,
 *   targetType?: string,
 *   targetId?: string,
 *   reason?: string,
 *   status?: string,
 *   before?: any,
 *   after?: any,
 *   meta?: any,
 *   rowCount?: number,
 *   ipHash?: string,
 *   cfColo?: string,
 *   createdAt?: string
 * }} entry
 */
export async function recordAdminAuditEvent(db, entry) {
  const id = `aud_${crypto.randomUUID()}`;
  const createdAt = entry.createdAt || new Date().toISOString();
  const latest = await db
    .get('SELECT seq, entry_hash FROM admin_audit_log ORDER BY seq DESC, created_at DESC LIMIT 1', [])
    .catch(() => null);
  const seq = Number(latest?.seq || 0) + 1;
  const prevHash = String(latest?.entry_hash || 'GENESIS');

  const row = {
    id,
    seq,
    actor_user_id: String(entry.actorUserId || '').slice(0, 128),
    actor_email: String(entry.actorEmail || '').slice(0, 180),
    actor_type: String(entry.actorType || 'human').slice(0, 32),
    actor_role: String(entry.actorRole || '').slice(0, 64),
    access_mode: String(entry.accessMode || 'session').slice(0, 48),
    step_up_id: String(entry.stepUpId || '').slice(0, 96),
    action: String(entry.action || 'unknown').slice(0, 120),
    target_type: String(entry.targetType || '').slice(0, 64),
    target_id: String(entry.targetId || '').slice(0, 180),
    reason: String(entry.reason || '').trim().slice(0, 320),
    status: String(entry.status || 'ok').slice(0, 24),
    before_json: safeAuditJson(entry.before),
    after_json: safeAuditJson(entry.after),
    meta_json: safeAuditJson(entry.meta ?? {}) || '{}',
    row_count: Math.max(0, Math.floor(Number(entry.rowCount || 0))),
    ip_hash: String(entry.ipHash || '').slice(0, 48),
    cf_colo: String(entry.cfColo || '').slice(0, 16),
    prev_hash: prevHash,
    created_at: createdAt
  };
  const entryHash = await computeAuditEntryHash(row);

  await db.run(
    `INSERT INTO admin_audit_log (
      id, seq, actor_user_id, actor_email, actor_type, actor_role, access_mode, step_up_id,
      action, target_type, target_id, reason, status, before_json, after_json, meta_json,
      row_count, ip_hash, cf_colo, prev_hash, entry_hash, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      row.id,
      row.seq,
      row.actor_user_id,
      row.actor_email,
      row.actor_type,
      row.actor_role,
      row.access_mode,
      row.step_up_id,
      row.action,
      row.target_type,
      row.target_id,
      row.reason,
      row.status,
      row.before_json,
      row.after_json,
      row.meta_json,
      row.row_count,
      row.ip_hash,
      row.cf_colo,
      row.prev_hash,
      entryHash,
      row.created_at
    ]
  );

  return { id, seq, prevHash, entryHash, createdAt };
}

/**
 * Verifies the SHA-256 tamper-evident linkage across the `admin_audit_log` chain.
 * @param {DbAdapter} db
 * @param {{ limit?: number }} [opts]
 */
export async function verifyAdminAuditChain(db, { limit = 500 } = {}) {
  const safeLimit = Math.max(1, Math.min(2000, Number(limit) || 500));
  const totalRow = await db.get('SELECT COUNT(*) AS cnt FROM admin_audit_log', []).catch(() => ({ cnt: 0 }));
  const totalCount = Number(totalRow?.cnt || 0);
  const rows = await db.all(
    `SELECT * FROM (
       SELECT * FROM admin_audit_log ORDER BY seq DESC LIMIT ?
     ) sub ORDER BY seq ASC`,
    [safeLimit]
  );
  if (!Array.isArray(rows) || rows.length === 0) {
    return {
      ok: true,
      checked: 0,
      totalCount,
      firstSeq: 0,
      lastSeq: 0,
      latestHash: 'GENESIS',
      brokenAtId: '',
      brokenAtSeq: 0,
      brokenReason: ''
    };
  }

  let expectedPrev = rows[0].seq === 1 ? 'GENESIS' : String(rows[0].prev_hash || '');
  for (let i = 0; i < rows.length; i += 1) {
    const r = rows[i];
    if (i > 0 && Number(r.seq) !== Number(rows[i - 1].seq) + 1) {
      return {
        ok: false,
        checked: i + 1,
        totalCount,
        firstSeq: Number(rows[0].seq),
        lastSeq: Number(rows[rows.length - 1].seq),
        latestHash: String(rows[rows.length - 1].entry_hash || ''),
        brokenAtId: String(r.id),
        brokenAtSeq: Number(r.seq),
        brokenReason: `Sequence gap between #${rows[i - 1].seq} and #${r.seq}`
      };
    }
    if (String(r.prev_hash || '') !== expectedPrev) {
      return {
        ok: false,
        checked: i + 1,
        totalCount,
        firstSeq: Number(rows[0].seq),
        lastSeq: Number(rows[rows.length - 1].seq),
        latestHash: String(rows[rows.length - 1].entry_hash || ''),
        brokenAtId: String(r.id),
        brokenAtSeq: Number(r.seq),
        brokenReason: `prev_hash mismatch at seq #${r.seq}`
      };
    }
    const recomputed = await computeAuditEntryHash(r);
    if (recomputed !== String(r.entry_hash || '')) {
      return {
        ok: false,
        checked: i + 1,
        totalCount,
        firstSeq: Number(rows[0].seq),
        lastSeq: Number(rows[rows.length - 1].seq),
        latestHash: String(rows[rows.length - 1].entry_hash || ''),
        brokenAtId: String(r.id),
        brokenAtSeq: Number(r.seq),
        brokenReason: `entry_hash digest mismatch at seq #${r.seq} (row content modified)`
      };
    }
    expectedPrev = recomputed;
  }

  return {
    ok: true,
    checked: rows.length,
    totalCount,
    firstSeq: Number(rows[0].seq),
    lastSeq: Number(rows[rows.length - 1].seq),
    latestHash: String(rows[rows.length - 1].entry_hash || ''),
    brokenAtId: '',
    brokenAtSeq: 0,
    brokenReason: ''
  };
}

/**
 * Lists paginated `admin_audit_log` rows with optional filtering.
 * @param {DbAdapter} db
 * @param {{ limit?: number, offset?: number, action?: string, actor?: string, targetType?: string, targetId?: string }} [opts]
 */
export async function listAdminAuditLog(
  db,
  { limit = 50, offset = 0, action = '', actor = '', targetType = '', targetId = '' } = {}
) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 50));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const where = [];
  const params = [];

  if (action.trim()) {
    where.push('action LIKE ?');
    params.push(`%${action.trim()}%`);
  }
  if (actor.trim()) {
    where.push('(LOWER(actor_email) LIKE ? OR actor_user_id LIKE ?)');
    const q = `%${actor.trim().toLowerCase()}%`;
    params.push(q, `%${actor.trim()}%`);
  }
  if (targetType.trim()) {
    where.push('target_type = ?');
    params.push(targetType.trim());
  }
  if (targetId.trim()) {
    where.push('target_id LIKE ?');
    params.push(`%${targetId.trim()}%`);
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRow = await db.get(`SELECT COUNT(*) AS cnt FROM admin_audit_log ${whereSql}`, params);
  const rows = await db.all(
    `SELECT * FROM admin_audit_log ${whereSql} ORDER BY seq DESC, created_at DESC LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  return {
    total: Number(countRow?.cnt || 0),
    limit: safeLimit,
    offset: safeOffset,
    entries: (rows || []).map((r) => ({
      id: r.id,
      seq: Number(r.seq || 0),
      actorUserId: r.actor_user_id || '',
      actorEmail: r.actor_email || '',
      actorType: r.actor_type || 'human',
      actorRole: r.actor_role || '',
      accessMode: r.access_mode || 'session',
      stepUpId: r.step_up_id || '',
      action: r.action || '',
      targetType: r.target_type || '',
      targetId: r.target_id || '',
      reason: r.reason || '',
      status: r.status || 'ok',
      before: r.before_json ? safeParseJson(r.before_json) : null,
      after: r.after_json ? safeParseJson(r.after_json) : null,
      meta: r.meta_json ? safeParseJson(r.meta_json) : {},
      rowCount: Number(r.row_count || 0),
      ipHash: r.ip_hash || '',
      cfColo: r.cf_colo || '',
      prevHash: r.prev_hash || '',
      entryHash: r.entry_hash || '',
      createdAt: r.created_at || ''
    }))
  };
}

/** @param {string} text */
function safeParseJson(text) {
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/**
 * Records a unified server-side user or AI agent action into D1 `user_action_events`.
 * Never throws so callers can fire-and-forget via `ctx.waitUntil(...)`.
 * @param {DbAdapter} db
 * @param {{
 *   userId?: string,
 *   agentId?: string,
 *   actorLabel?: string,
 *   actorType?: string,
 *   sessionId?: string,
 *   action: string,
 *   category?: string,
 *   parcelId?: string,
 *   sculptureId?: string,
 *   status?: string,
 *   latencyMs?: number | null,
 *   deviceClass?: string,
 *   country?: string,
 *   cfColo?: string,
 *   geohash?: string,
 *   meta?: any,
 *   tsMs?: number
 * }} ev
 */
export async function recordUserActionEvent(db, ev) {
  if (!db || !ev?.action) return null;
  try {
    const id = `act_${crypto.randomUUID()}`;
    const tsMs = Number.isFinite(Number(ev.tsMs)) ? Math.floor(Number(ev.tsMs)) : Date.now();
    const createdAt = new Date(tsMs).toISOString();
    const geohash6 = String(ev.geohash || '').trim().slice(0, 6);
    const metaJson = safeAuditJson(ev.meta ?? {}, 2048) || '{}';
    const latency = Number.isFinite(Number(ev.latencyMs)) ? Number(ev.latencyMs) : null;

    await db.run(
      `INSERT INTO user_action_events (
        id, ts_ms, user_id, agent_id, actor_label, actor_type, session_id,
        action, category, parcel_id, sculpture_id, status, latency_ms,
        device_class, country, cf_colo, geohash_6, meta_json, basin_exported_at, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, '', ?)`,
      [
        id,
        tsMs,
        String(ev.userId || '').slice(0, 128),
        String(ev.agentId || '').slice(0, 128),
        String(ev.actorLabel || '').slice(0, 120),
        String(ev.actorType || 'user').slice(0, 24),
        String(ev.sessionId || '').slice(0, 96),
        String(ev.action || '').slice(0, 96),
        String(ev.category || 'app').slice(0, 40),
        String(ev.parcelId || '').trim().toUpperCase().slice(0, 64),
        String(ev.sculptureId || '').trim().slice(0, 96),
        String(ev.status || 'ok').slice(0, 24),
        latency,
        String(ev.deviceClass || '').slice(0, 32),
        String(ev.country || '').trim().toUpperCase().slice(0, 8),
        String(ev.cfColo || '').trim().toUpperCase().slice(0, 12),
        geohash6,
        metaJson,
        createdAt
      ]
    );
    return { id, tsMs, createdAt };
  } catch {
    return null;
  }
}

/**
 * Optional Cloudflare Basin Pipelines NDJSON exporter hook (called from scheduled cron once
 * `BASIN_PIPELINE_ENDPOINT` is provisioned). Streams unexported `user_action_events` in clean
 * Iceberg-ready JSON batches and stamps `basin_exported_at`.
 *
 * @param {DbAdapter} db
 * @param {{ basinEndpoint?: string, basinToken?: string, batchSize?: number, fetchImpl?: typeof fetch }} opts
 */
export async function flushUserActionEventsToBasin(
  db,
  { basinEndpoint = '', basinToken = '', batchSize = 200, fetchImpl = globalThis.fetch } = {}
) {
  const endpoint = String(basinEndpoint || '').trim();
  if (!endpoint) {
    return { configured: false, exported: 0, skippedReason: 'BASIN_PIPELINE_ENDPOINT not set' };
  }
  const safeBatch = Math.max(1, Math.min(1000, Number(batchSize) || 200));
  const rows = await db.all(
    `SELECT id, ts_ms, user_id, agent_id, actor_label, actor_type, session_id,
            action, category, parcel_id, sculpture_id, status, latency_ms,
            device_class, country, cf_colo, geohash_6, meta_json, created_at
     FROM user_action_events
     WHERE basin_exported_at = ''
     ORDER BY ts_ms ASC
     LIMIT ?`,
    [safeBatch]
  );
  if (!rows || rows.length === 0) {
    return { configured: true, exported: 0 };
  }

  const payload = rows.map((r) => ({
    schema_version: ADMIN_SCHEMA_VERSION,
    id: r.id,
    ts_ms: Number(r.ts_ms || 0),
    user_id: r.user_id || '',
    agent_id: r.agent_id || '',
    actor_label: r.actor_label || '',
    actor_type: r.actor_type || 'user',
    session_id: r.session_id || '',
    action: r.action || '',
    category: r.category || 'app',
    parcel_id: r.parcel_id || '',
    sculpture_id: r.sculpture_id || '',
    status: r.status || 'ok',
    latency_ms: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms),
    device_class: r.device_class || '',
    country: r.country || '',
    cf_colo: r.cf_colo || '',
    geohash_6: r.geohash_6 || '',
    meta_json: r.meta_json || '{}',
    created_at: r.created_at || ''
  }));

  /** @type {Record<string, string>} */
  const headers = {
    'Content-Type': 'application/json',
    'User-Agent': 'sprayland-basin-exporter/1.0'
  };
  if (basinToken) {
    headers.Authorization = `Bearer ${basinToken}`;
  }

  const res = await fetchImpl(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify(payload)
  });
  if (!res.ok) {
    throw new Error(`Basin pipeline ingest returned HTTP ${res.status}`);
  }

  const exportedAt = new Date().toISOString();
  const ids = rows.map((r) => r.id);
  // Chunk IN (...) updates to stay safely under SQLite/D1 parameter limits
  for (let i = 0; i < ids.length; i += 60) {
    const slice = ids.slice(i, i + 60);
    const placeholders = slice.map(() => '?').join(',');
    await db.run(
      `UPDATE user_action_events SET basin_exported_at = ? WHERE id IN (${placeholders})`,
      [exportedAt, ...slice]
    );
  }
  return { configured: true, exported: rows.length, exportedAt };
}

/**
 * Prunes hot `user_action_events` older than `retentionDays`. If Basin export is active, retains
 * unexported rows up to `retentionDays * 2` as a brief outage buffer before pruning.
 * @param {DbAdapter} db
 * @param {{ retentionDays?: number, basinConfigured?: boolean }} [opts]
 */
export async function pruneOldUserActionEvents(
  db,
  { retentionDays = ADMIN_ACTION_RETENTION_DAYS, basinConfigured = false } = {}
) {
  const days = Math.max(1, Math.min(365, Number(retentionDays) || ADMIN_ACTION_RETENTION_DAYS));
  const cutoffMs = Date.now() - days * 86_400_000;
  const hardCutoffMs = Date.now() - days * 2 * 86_400_000;
  const res = basinConfigured
    ? await db.run(
        `DELETE FROM user_action_events
         WHERE (ts_ms < ? AND basin_exported_at != '') OR ts_ms < ?`,
        [cutoffMs, hardCutoffMs]
      )
    : await db.run('DELETE FROM user_action_events WHERE ts_ms < ?', [cutoffMs]);
  return { deleted: Number(res?.changes ?? res?.meta?.changes ?? 0) };
}
