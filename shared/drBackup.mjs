// @ts-check
/**
 * Shared pure helpers for SPRAY.LAND 3-2-1-1-0 Disaster Recovery (DR) backups,
 * Grandfather-Father-Son (GFS) retention, SQL dump sanity checks, restore drill
 * row-parity verification, failover wrangler rendering, and zero-PII manifest auditing.
 *
 * Zero Node-only imports so both Node scripts and Cloudflare Workers/tests can reuse it.
 */

export const DR_MANIFEST_SCHEMA_VERSION = 'sprayland.dr-backup.v1';

export const DR_RETENTION_DEFAULTS = Object.freeze({
  sixHourlyDays: 7,
  dailyDays: 30,
  weeklyWeeks: 12,
  monthlyMonths: 12,
  minKeepCount: 1
});

/** Tables containing private PII, auth credentials, encrypted wallets, or E2EE room data. */
export const SENSITIVE_DR_TABLES = Object.freeze([
  'users',
  'user_passkeys',
  'user_push_subscriptions',
  'user_notification_prefs',
  'user_notifications',
  'user_snapshot_prefs',
  'web_push_config',
  'webauthn_auth_challenges',
  'webauthn_reg_challenges',
  'agent_sessions',
  'agent_auth_challenges',
  'mcp_pairings',
  'land_signature_requests',
  'payout_address_proofs',
  'sculpture_chat_boards',
  'sculpture_chat_grants',
  'sculpture_chat_messages',
  'user_chat_key_backups',
  'sculpture_drafts',
  'abuse_strikes',
  'abuse_action_timestamps'
]);

/** Core application tables that must exist in every valid D1 logical dump. */
export const CORE_REQUIRED_TABLES = Object.freeze([
  'users',
  'land_parcels',
  'sculptures',
  'sculpture_models',
  'land_volumes',
  'land_steward_state',
  'land_settings'
]);

/** Runtime secret names required to stand up a full failover deployment (names only, zero values). */
export const REQUIRED_FAILOVER_SECRETS = Object.freeze([
  { name: 'WALLET_ENCRYPTION_KEY', critical: true, purpose: 'Decrypts users.encrypted_wallet_json embedded wallets' },
  { name: 'SESSION_SECRET', critical: true, purpose: 'Signs user & admin authentication JWT/session cookies' },
  { name: 'ROBINHOOD_RELAYER_PRIVATE_KEY', critical: true, purpose: 'Submits sponsored on-chain mint & deed transactions' },
  { name: 'PINATA_JWT', critical: false, purpose: 'Pins new 3D artwork models & metadata to IPFS via Pinata' },
  { name: 'GOOGLE_CLIENT_ID', critical: true, purpose: 'Verifies Google Sign-In OAuth ID tokens' },
  { name: 'GOOGLE_MAPS_API_KEY', critical: false, purpose: 'Geocoding & place search lookups' },
  { name: 'ADMIN_EMAILS', critical: false, purpose: 'Comma-separated operator accounts for admin endpoints' }
]);

const AGE_PUBKEY_RE = /^age1[qpzry9x8gf2tvdw0s3jn54khce6mua7l]{58}$/;
const NATIVE_X25519_PUBKEY_RE = /^spraydr1:[A-Za-z0-9+/=_-]{32,128}$/;
const AGE_SECRET_PREFIX = ['AGE', 'SECRET', 'KEY', ''].join('-');
const EMAIL_VALUE_RE = /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/;
const OAUTH_SUB_RE = /\bgoogle:\d{8,}\b/i;
const HEX_PRIVKEY_RE = /\b0x[a-fA-F0-9]{64}\b/;
const FORBIDDEN_KEY_RE =
  /(email|encrypted_wallet|private_key|secret|password|passkey|push_subscription|jwt|session_token|bearer|mnemonic|seed_phrase|clue_answer|oauth_sub|creator_sub|owner_sub)/i;
const ALLOWED_SHA_KEY_RE = /(sha256|hash|digest|commit|bookmark)/i;

/**
 * Validates an asymmetric backup encryption public key (`age1...` or `spraydr1:...`).
 * Explicitly rejects secret keys so private material is never placed into public CI vars.
 * @param {string} rawKey
 * @returns {{ ok: boolean, format: 'age'|'native-x25519'|null, key: string, error?: string }}
 */
export function parseBackupPublicKey(rawKey) {
  const key = String(rawKey || '').trim();
  if (!key) {
    return { ok: false, format: null, key: '', error: 'Backup encryption public key is empty.' };
  }
  if (key.toUpperCase().startsWith(AGE_SECRET_PREFIX) || key.startsWith('spraydr-sec1:')) {
    return {
      ok: false,
      format: null,
      key: '',
      error: 'Refused: secret key supplied where ONLY a public encryption key is permitted.'
    };
  }
  if (AGE_PUBKEY_RE.test(key)) {
    return { ok: true, format: 'age', key };
  }
  if (NATIVE_X25519_PUBKEY_RE.test(key)) {
    return { ok: true, format: 'native-x25519', key };
  }
  return {
    ok: false,
    format: null,
    key: '',
    error: 'Invalid backup public key format (expected age1... Bech32 or spraydr1:... X25519 public key).'
  };
}

/**
 * Recursively scans a JSON-serializable public manifest object for accidental PII or secrets.
 * Fails closed: returns `{ ok: false, violations: [...] }` if anything suspicious appears.
 * @param {any} value
 * @param {string} [pathPrefix]
 * @returns {{ ok: boolean, violations: string[] }}
 */
export function auditNoPlaintextSensitiveFields(value, pathPrefix = '$') {
  /** @type {string[]} */
  const violations = [];

  const visit = (node, nodePath, keyName = '') => {
    if (node === null || node === undefined) return;
    if (typeof node === 'string') {
      const upper = node.toUpperCase();
      if (upper.includes(AGE_SECRET_PREFIX) || node.includes('spraydr-sec1:')) {
        violations.push(`${nodePath}: contains backup secret key prefix`);
      }
      if (EMAIL_VALUE_RE.test(node)) {
        violations.push(`${nodePath}: contains email-like value`);
      }
      if (OAUTH_SUB_RE.test(node)) {
        violations.push(`${nodePath}: contains raw OAuth subject ID`);
      }
      if (!ALLOWED_SHA_KEY_RE.test(keyName) && HEX_PRIVKEY_RE.test(node)) {
        violations.push(`${nodePath}: contains 32-byte 0x hex string in non-hash field`);
      }
      if (/^eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(node.trim())) {
        violations.push(`${nodePath}: contains JWT-like token`);
      }
      if (node.includes('PRIVATE KEY-----')) {
        violations.push(`${nodePath}: contains PEM private key header`);
      }
      return;
    }
    if (Array.isArray(node)) {
      for (let i = 0; i < node.length; i += 1) {
        visit(node[i], `${nodePath}[${i}]`, keyName);
      }
      return;
    }
    if (typeof node === 'object') {
      for (const [k, v] of Object.entries(node)) {
        const childPath = `${nodePath}.${k}`;
        if (FORBIDDEN_KEY_RE.test(k)) {
          violations.push(`${childPath}: forbidden sensitive key name "${k}"`);
          continue;
        }
        visit(v, childPath, k);
      }
    }
  };

  visit(value, pathPrefix);
  return { ok: violations.length === 0, violations };
}

/**
 * Produces a deterministic, strictly zero-PII public DR manifest suitable for publishing
 * on the Status Portal (`/status/backups/`) and verifying backup freshness without revealing
 * private vault URLs, user data, or secrets.
 * @param {Record<string, any>} input
 */
export function buildPublicDrManifest(input = {}) {
  const capturedAt = String(input.capturedAt || new Date().toISOString());
  const snapshotId = String(input.snapshotId || capturedAt.replace(/[:.]/g, '-'));
  const ciphertextSha256 = String(input.ciphertextSha256 || '').toLowerCase().trim();
  const destinations = Array.isArray(input.destinations)
    ? input.destinations
        .filter((d) => d && typeof d === 'object')
        .map((d) => ({
          id: String(d.id || 'unknown'),
          kind: String(d.kind || 'object-store'),
          provider: String(d.provider || 'unknown'),
          immutable: Boolean(d.immutable),
          status: String(d.status || 'unknown'),
          verifiedAt: d.verifiedAt ? String(d.verifiedAt) : capturedAt
        }))
    : [];

  const manifest = {
    schemaVersion: DR_MANIFEST_SCHEMA_VERSION,
    snapshotId,
    capturedAt,
    commitSha: String(input.commitSha || '').slice(0, 40),
    retentionTier: String(input.retentionTier || '6-hourly'),
    encryption: {
      method: String(input.encryptionMethod || 'age-x25519'),
      asymmetricPublicKeyOnly: true,
      ciphertextBytes: Math.max(0, Number(input.ciphertextBytes || 0)),
      ciphertextSha256,
      ciphertextSha256Short: ciphertextSha256 ? ciphertextSha256.slice(0, 12) : ''
    },
    database: {
      engine: 'cloudflare-d1-sqlite',
      rawSqlBytes: Math.max(0, Number(input.d1BytesRaw || 0)),
      compressedBytes: Math.max(0, Number(input.d1BytesCompressed || 0)),
      tableCount: Math.max(0, Number(input.tableCount || 0)),
      totalRows: Math.max(0, Number(input.totalRows || 0)),
      timeTravelBookmarkHash: String(input.d1BookmarkHash || '').slice(0, 16)
    },
    kv: {
      keyCount: Math.max(0, Number(input.kvKeyCount || 0))
    },
    ipfs: {
      indexedCidCount: Math.max(0, Number(input.ipfsCidCount || 0))
    },
    media: {
      objectCount: Math.max(0, Number(input.mediaObjectCount || 0)),
      totalBytes: Math.max(0, Number(input.mediaTotalBytes || 0)),
      secondaryR2Synced: Boolean(input.secondaryR2Synced),
      offCloudflareSynced: Boolean(input.offCloudflareSynced)
    },
    targets: {
      rpoCloudflareSeconds: 1,
      rpoOffCloudflareHours: 6,
      rtoMinutes: 15
    },
    destinations
  };

  const audit = auditNoPlaintextSensitiveFields(manifest);
  if (!audit.ok) {
    throw new Error(`Public DR manifest failed zero-PII audit: ${audit.violations.join('; ')}`);
  }
  return manifest;
}

/**
 * Formats an ISO UTC week key (`YYYY-Www`) per ISO-8601.
 * @param {Date} date
 * @returns {string}
 */
function isoWeekKey(date) {
  const d = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
  const dayNum = d.getUTCDay() || 7;
  d.setUTCDate(d.getUTCDate() + 4 - dayNum);
  const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((d.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${d.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

/**
 * Grandfather-Father-Son (GFS) retention classifier.
 * Keeps:
 *  - Every snapshot within `sixHourlyDays` (default 7d)
 *  - Latest snapshot per UTC day for `dailyDays` (default 30d)
 *  - Latest snapshot per ISO UTC week for `weeklyWeeks` (default 12w)
 *  - Latest snapshot per UTC month for `monthlyMonths` (default 12m)
 *  - Always preserves at least `minKeepCount` (default 1) newest snapshot regardless of age.
 *
 * @param {Array<{ id: string, createdAt: string }>} snapshots
 * @param {{ nowMs?: number, policy?: Partial<typeof DR_RETENTION_DEFAULTS> }} [opts]
 */
export function classifyGfsRetention(snapshots, { nowMs = Date.now(), policy = {} } = {}) {
  const cfg = { ...DR_RETENTION_DEFAULTS, ...(policy || {}) };
  const DAY_MS = 86400000;
  const parsed = (Array.isArray(snapshots) ? snapshots : [])
    .map((s) => ({
      ...s,
      id: String(s?.id || ''),
      ts: Date.parse(String(s?.createdAt || ''))
    }))
    .filter((s) => s.id && Number.isFinite(s.ts))
    .sort((a, b) => b.ts - a.ts || b.id.localeCompare(a.id));

  /** @type {Record<string, string>} */
  const tierById = {};
  const keepSet = new Set();
  const seenDays = new Set();
  const seenWeeks = new Set();
  const seenMonths = new Set();

  for (const snap of parsed) {
    const ageMs = Math.max(0, nowMs - snap.ts);
    const dt = new Date(snap.ts);
    const dayKey = dt.toISOString().slice(0, 10);
    const weekKey = isoWeekKey(dt);
    const monthKey = dt.toISOString().slice(0, 7);

    if (ageMs <= cfg.sixHourlyDays * DAY_MS) {
      keepSet.add(snap.id);
      tierById[snap.id] = '6-hourly';
      seenDays.add(dayKey);
      seenWeeks.add(weekKey);
      seenMonths.add(monthKey);
      continue;
    }
    if (ageMs <= cfg.dailyDays * DAY_MS && !seenDays.has(dayKey)) {
      keepSet.add(snap.id);
      tierById[snap.id] = 'daily';
      seenDays.add(dayKey);
      seenWeeks.add(weekKey);
      seenMonths.add(monthKey);
      continue;
    }
    if (ageMs <= cfg.weeklyWeeks * 7 * DAY_MS && !seenWeeks.has(weekKey)) {
      keepSet.add(snap.id);
      tierById[snap.id] = 'weekly';
      seenWeeks.add(weekKey);
      seenMonths.add(monthKey);
      continue;
    }
    if (ageMs <= cfg.monthlyMonths * 31 * DAY_MS && !seenMonths.has(monthKey)) {
      keepSet.add(snap.id);
      tierById[snap.id] = 'monthly';
      seenMonths.add(monthKey);
    }
  }

  // Safety floor: never wipe out the newest snapshot(s) even if all backups are old.
  const floor = Math.max(1, Number(cfg.minKeepCount || 1));
  for (let i = 0; i < Math.min(floor, parsed.length); i += 1) {
    if (!keepSet.has(parsed[i].id)) {
      keepSet.add(parsed[i].id);
      tierById[parsed[i].id] = 'safety-floor';
    }
  }

  const keep = parsed.filter((s) => keepSet.has(s.id)).map((s) => ({ id: s.id, createdAt: s.createdAt, tier: tierById[s.id] }));
  const prune = parsed.filter((s) => !keepSet.has(s.id)).map((s) => ({ id: s.id, createdAt: s.createdAt }));
  return { keep, prune, tierById };
}

/**
 * Verifies a logical D1/SQLite SQL dump is structurally plausible and not a truncated/error artifact.
 * @param {string} sqlText
 * @param {{ minBytes?: number, requiredTables?: readonly string[] }} [opts]
 */
export function validateSqlDumpSanity(sqlText, { minBytes = 512, requiredTables = CORE_REQUIRED_TABLES } = {}) {
  const text = String(sqlText || '');
  /** @type {string[]} */
  const errors = [];

  if (text.length < minBytes) {
    errors.push(`SQL dump too small (${text.length} chars < ${minBytes} minimum).`);
  }
  if (/^\s*(\[ERROR\]|✘|Error:|Authentication error)/m.test(text.slice(0, 1024))) {
    errors.push('SQL dump starts with a CLI/Wrangler error header instead of SQL statements.');
  }
  const tableMatches = new Set();
  const re = /CREATE\s+TABLE\s+(?:IF\s+NOT\s+EXISTS\s+)?[`"[]?([A-Za-z0-9_]+)[`"\]]?/gi;
  let m;
  while ((m = re.exec(text)) !== null) {
    tableMatches.add(m[1].toLowerCase());
  }
  for (const req of requiredTables) {
    if (!tableMatches.has(String(req).toLowerCase())) {
      errors.push(`Missing required table DDL: ${req}`);
    }
  }
  const trimmed = text.trimEnd();
  if (trimmed && !trimmed.endsWith(';')) {
    errors.push('SQL dump does not end with a semicolon (possible truncated export).');
  }
  if (/BEGIN\s+TRANSACTION\s*;/i.test(text) && !/COMMIT\s*;/i.test(text)) {
    errors.push('SQL dump opened BEGIN TRANSACTION without matching COMMIT.');
  }

  return {
    ok: errors.length === 0,
    tableCount: tableMatches.size,
    tables: Array.from(tableMatches).sort(),
    errors
  };
}

/**
 * Verifies exact table row-count parity between an exported backup manifest and a restored SQLite DB.
 * @param {Record<string, number>} expectedCounts
 * @param {Record<string, number>} actualCounts
 * @param {{ ignoreTables?: string[] }} [opts]
 */
export function verifyTableRowParity(expectedCounts = {}, actualCounts = {}, { ignoreTables = ['sqlite_sequence', '_cf_KV', 'd1_migrations'] } = {}) {
  const ignored = new Set(ignoreTables.map((t) => String(t).toLowerCase()));
  /** @type {Array<{ table: string, expected: number|null, actual: number|null, reason: string }>} */
  const mismatches = [];

  const allTables = new Set([
    ...Object.keys(expectedCounts || {}),
    ...Object.keys(actualCounts || {})
  ]);

  let checkedTables = 0;
  let totalExpectedRows = 0;
  let totalActualRows = 0;

  for (const tbl of Array.from(allTables).sort()) {
    if (ignored.has(tbl.toLowerCase()) || tbl.startsWith('sqlite_')) continue;
    checkedTables += 1;
    const hasExp = Object.prototype.hasOwnProperty.call(expectedCounts, tbl);
    const hasAct = Object.prototype.hasOwnProperty.call(actualCounts, tbl);
    const expVal = hasExp ? Number(expectedCounts[tbl]) : null;
    const actVal = hasAct ? Number(actualCounts[tbl]) : null;

    if (expVal !== null) totalExpectedRows += expVal;
    if (actVal !== null) totalActualRows += actVal;

    if (!hasAct) {
      mismatches.push({ table: tbl, expected: expVal, actual: null, reason: 'missing_in_restored_db' });
    } else if (!hasExp) {
      mismatches.push({ table: tbl, expected: null, actual: actVal, reason: 'unexpected_in_restored_db' });
    } else if (expVal !== actVal) {
      mismatches.push({ table: tbl, expected: expVal, actual: actVal, reason: 'row_count_mismatch' });
    }
  }

  return {
    ok: mismatches.length === 0,
    checkedTables,
    totalExpectedRows,
    totalActualRows,
    mismatches
  };
}

/**
 * Renders a failover `wrangler.toml` from `deploy/wrangler.failover.toml.template`.
 * Ensures zero leftover `{{PLACEHOLDER}}` tokens remain.
 * @param {string} templateText
 * @param {{
 *   workerName?: string,
 *   publicUrl: string,
 *   apiOrigin: string,
 *   d1Name: string,
 *   d1Id: string,
 *   kvId: string,
 *   r2Bucket: string,
 *   apiCustomDomain?: string,
 *   zoneName?: string,
 *   ipfsGateway?: string,
 *   network?: string,
 *   resaleFeeBps?: string|number
 * }} params
 */
export function renderFailoverWranglerToml(templateText, params) {
  const publicUrl = String(params.publicUrl || '').replace(/\/+$/, '');
  const apiOrigin = String(params.apiOrigin || '').replace(/\/+$/, '');
  const routesBlock =
    params.apiCustomDomain && params.zoneName
      ? [
          'routes = [',
          `  { pattern = "${params.apiCustomDomain}", custom_domain = true },`,
          `  { pattern = "${params.zoneName}/*", zone_name = "${params.zoneName}" },`,
          `  { pattern = "www.${params.zoneName}/*", zone_name = "${params.zoneName}" }`,
          ']'
        ].join('\n')
      : '# Custom routes omitted — serving via *.workers.dev until DNS cutover.';

  const replacements = {
    WORKER_NAME: String(params.workerName || 'graffiland-api-failover'),
    ROUTES_BLOCK: routesBlock,
    PUBLIC_URL: publicUrl || 'https://spray.land',
    API_ORIGIN: apiOrigin || 'https://api.spray.land',
    ROBINHOOD_NETWORK: String(params.network || 'testnet'),
    ROBINHOOD_RESALE_FEE_BPS: String(params.resaleFeeBps ?? '500'),
    IPFS_GATEWAY: String(params.ipfsGateway || 'https://gateway.pinata.cloud/ipfs'),
    D1_DATABASE_NAME: String(params.d1Name || 'graffiland-db-failover'),
    D1_DATABASE_ID: String(params.d1Id || ''),
    KV_NAMESPACE_ID: String(params.kvId || ''),
    R2_BUCKET_NAME: String(params.r2Bucket || 'graffiland-media-failover')
  };

  if (!replacements.D1_DATABASE_ID || !replacements.KV_NAMESPACE_ID) {
    throw new Error('D1_DATABASE_ID and KV_NAMESPACE_ID are required to render failover wrangler.toml.');
  }

  let out = String(templateText || '');
  for (const [k, v] of Object.entries(replacements)) {
    out = out.replaceAll(`{{${k}}}`, v);
  }
  const leftover = out.match(/\{\{[A-Z0-9_]+\}\}/g);
  if (leftover && leftover.length > 0) {
    throw new Error(`Unresolved template placeholders: ${leftover.join(', ')}`);
  }
  return out;
}
