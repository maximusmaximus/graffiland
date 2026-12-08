#!/usr/bin/env node
/**
 * SPRAY.LAND 3-2-1-1-0 Encrypted Disaster Recovery (DR) Backup CLI.
 *
 * Exports D1 database SQL + Time Travel bookmark hash + KV keys + IPFS CID audit ledger,
 * packs & compresses the bundle, encrypts asymmetrically using `age` (X25519 public key)
 * OR Node 24 native X25519 + HKDF-SHA256 + AES-256-GCM envelope (`spraydr1:...`), and emits
 * a strictly zero-PII `manifest.public.json` safe for the Status Portal.
 *
 * Security invariant: ONLY the PUBLIC encryption key is accepted. Secret keys are rejected.
 *
 * Usage:
 *   node scripts/dr-backup.mjs --out-dir ./dr-out --public-key "$AGE_PUBLIC_KEY"
 *   node scripts/dr-backup.mjs --sqlite ./local.db --out-dir ./dr-out --public-key "spraydr1:..."
 *   node scripts/dr-backup.mjs --plan-prune ./releases.json
 */

import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { pathToFileURL } from 'node:url';
import zlib from 'node:zlib';
import {
  buildPublicDrManifest,
  classifyGfsRetention,
  parseBackupPublicKey,
  validateSqlDumpSanity
} from '../shared/drBackup.mjs';

const NATIVE_ENVELOPE_MAGIC = Buffer.from('SPRAYDR1', 'ascii');
const NATIVE_HKDF_INFO = Buffer.from('sprayland-dr-backup-v1-aes256gcm', 'ascii');

function parseArgs(argv) {
  const args = {
    outDir: path.resolve('.dr-backups'),
    sqlite: '',
    publicKey: process.env.AGE_PUBLIC_KEY || process.env.DR_PUBLIC_KEY || '',
    d1Name: process.env.DR_D1_NAME || 'graffiland-db',
    kvNamespaceId: process.env.DR_KV_NAMESPACE_ID || '11c207aac8364895a0e5d927738a75c7',
    wranglerConfig: path.resolve('worker/wrangler.toml'),
    skipKv: false,
    skipBookmark: false,
    retentionTier: '6-hourly',
    commitSha: process.env.GITHUB_SHA || '',
    mediaObjectCount: Number(process.env.DR_MEDIA_OBJECT_COUNT || 0),
    mediaTotalBytes: Number(process.env.DR_MEDIA_TOTAL_BYTES || 0),
    planPrune: '',
    allowUnencryptedLocalDrill: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--public-key' && argv[i + 1]) args.publicKey = String(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
    else if (a === '--kv-id' && argv[i + 1]) args.kvNamespaceId = String(argv[++i]);
    else if (a === '--wrangler-config' && argv[i + 1]) args.wranglerConfig = path.resolve(argv[++i]);
    else if (a === '--skip-kv') args.skipKv = true;
    else if (a === '--skip-bookmark') args.skipBookmark = true;
    else if (a === '--tier' && argv[i + 1]) args.retentionTier = String(argv[++i]);
    else if (a === '--commit' && argv[i + 1]) args.commitSha = String(argv[++i]);
    else if (a === '--plan-prune' && argv[i + 1]) args.planPrune = path.resolve(argv[++i]);
    else if (a === '--allow-unencrypted-local-drill') args.allowUnencryptedLocalDrill = true;
  }
  return args;
}

function sha256File(filePath) {
  const hash = crypto.createHash('sha256');
  hash.update(fs.readFileSync(filePath));
  return hash.digest('hex');
}

function sha256Text(text) {
  return crypto.createHash('sha256').update(String(text || ''), 'utf8').digest('hex');
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^%]/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

function runWrangler(wranglerArgs, { maxBuffer = 128 * 1024 * 1024 } = {}) {
  if (process.platform === 'win32') {
    const cmdLine = ['npx.cmd', 'wrangler', ...wranglerArgs.map(quoteWinArg)].join(' ');
    return execSync(cmdLine, { encoding: 'utf8', maxBuffer });
  }
  return execFileSync('npx', ['wrangler', ...wranglerArgs], { encoding: 'utf8', maxBuffer });
}

function hasCommand(cmd) {
  try {
    if (process.platform === 'win32') {
      execSync(`where ${cmd}`, { stdio: 'ignore' });
    } else {
      execFileSync('which', [cmd], { stdio: 'ignore' });
    }
    return true;
  } catch {
    return false;
  }
}

/**
 * Node 24 native X25519 + HKDF-SHA256 + AES-256-GCM asymmetric public-key encryption.
 * Used when a `spraydr1:<base64url-spki-der>` public key is supplied.
 */
export function encryptBufferNativeX25519(plaintextBuf, publicKeyStr) {
  const parsed = parseBackupPublicKey(publicKeyStr);
  if (!parsed.ok || parsed.format !== 'native-x25519') {
    throw new Error(parsed.error || 'Expected spraydr1:... native X25519 public key.');
  }
  const recipientDer = Buffer.from(parsed.key.slice('spraydr1:'.length), 'base64url');
  const recipientPub = crypto.createPublicKey({ key: recipientDer, format: 'der', type: 'spki' });
  const ephemeral = crypto.generateKeyPairSync('x25519');
  const shared = crypto.diffieHellman({ privateKey: ephemeral.privateKey, publicKey: recipientPub });
  const salt = crypto.randomBytes(32);
  const nonce = crypto.randomBytes(12);
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', shared, salt, NATIVE_HKDF_INFO, 32));
  const ephPubDer = ephemeral.publicKey.export({ format: 'der', type: 'spki' });

  const headerLen = Buffer.alloc(2);
  headerLen.writeUInt16BE(ephPubDer.length, 0);
  const aad = Buffer.concat([NATIVE_ENVELOPE_MAGIC, headerLen, ephPubDer, salt, nonce]);

  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, nonce);
  cipher.setAAD(aad);
  const ciphertext = Buffer.concat([cipher.update(plaintextBuf), cipher.final()]);
  const tag = cipher.getAuthTag();
  aesKey.fill(0);
  shared.fill(0);

  return Buffer.concat([aad, tag, ciphertext]);
}

/**
 * Generates a Node 24 native X25519 keypair (`spraydr1:...` public, `spraydr-sec1:...` secret).
 */
export function generateNativeX25519Keypair() {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('x25519');
  const pubDer = publicKey.export({ format: 'der', type: 'spki' });
  const privDer = privateKey.export({ format: 'der', type: 'pkcs8' });
  return {
    publicKey: `spraydr1:${pubDer.toString('base64url')}`,
    secretKey: `spraydr-sec1:${privDer.toString('base64url')}`
  };
}

function sqlLiteral(val) {
  if (val === null || val === undefined) return 'NULL';
  if (typeof val === 'number') return Number.isFinite(val) ? String(val) : 'NULL';
  if (typeof val === 'bigint') return val.toString();
  if (val instanceof Uint8Array || Buffer.isBuffer(val)) {
    return `X'${Buffer.from(val).toString('hex')}'`;
  }
  return `'${String(val).replace(/'/g, "''")}'`;
}

/**
 * Exports a local SQLite database cleanly to deterministic SQL + row counts + IPFS CID list.
 */
export function exportLocalSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  try {
    const tables = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL
         ORDER BY name ASC`
      )
      .all();
    const extras = db
      .prepare(
        `SELECT name, sql FROM sqlite_master
         WHERE type IN ('index', 'trigger', 'view') AND name NOT LIKE 'sqlite_%' AND sql IS NOT NULL
         ORDER BY type ASC, name ASC`
      )
      .all();

    const lines = ['PRAGMA foreign_keys=OFF;', 'BEGIN TRANSACTION;'];
    /** @type {Record<string, number>} */
    const rowCounts = {};
    let totalRows = 0;

    for (const t of tables) {
      const name = String(t.name);
      lines.push(`${String(t.sql).replace(/;\s*$/, '')};`);
      const rows = db.prepare(`SELECT * FROM "${name.replace(/"/g, '""')}"`).all();
      rowCounts[name] = rows.length;
      totalRows += rows.length;
      if (rows.length > 0) {
        const cols = Object.keys(rows[0]);
        const colList = cols.map((c) => `"${c.replace(/"/g, '""')}"`).join(', ');
        for (const r of rows) {
          const vals = cols.map((c) => sqlLiteral(r[c])).join(', ');
          lines.push(`INSERT INTO "${name.replace(/"/g, '""')}" (${colList}) VALUES (${vals});`);
        }
      }
    }

    for (const ex of extras) {
      lines.push(`${String(ex.sql).replace(/;\s*$/, '')};`);
    }
    lines.push('COMMIT;');

    const ipfsCids = extractIpfsCidsFromSqlite(db);
    return {
      sqlText: `${lines.join('\n')}\n`,
      rowCounts,
      totalRows,
      tableCount: tables.length,
      ipfsCids
    };
  } finally {
    db.close();
  }
}

function extractIpfsCidsFromSqlite(db) {
  const cids = new Set();
  const safeAll = (sql) => {
    try {
      return db.prepare(sql).all();
    } catch {
      return [];
    }
  };
  for (const r of safeAll(
    'SELECT ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid FROM sculptures'
  )) {
    for (const k of ['ipfs_metadata_cid', 'ipfs_model_cid', 'ipfs_image_cid']) {
      const v = String(r?.[k] || '').trim();
      if (v) cids.add(v);
    }
  }
  for (const r of safeAll('SELECT model_cid FROM sculpture_models')) {
    const v = String(r?.model_cid || '').trim();
    if (v) cids.add(v);
  }
  return Array.from(cids).sort();
}

/**
 * Counts table rows and extracts IPFS CIDs by loading a SQL dump into a temporary SQLite DB.
 */
function inspectSqlDumpInMemory(sqlText) {
  const db = new DatabaseSync(':memory:');
  try {
    db.exec(sqlText);
    const tables = db
      .prepare(
        `SELECT name FROM sqlite_master
         WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV', 'd1_migrations')
         ORDER BY name ASC`
      )
      .all();
    /** @type {Record<string, number>} */
    const rowCounts = {};
    let totalRows = 0;
    for (const t of tables) {
      const name = String(t.name);
      const cnt = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get();
      const n = Number(cnt?.c || 0);
      rowCounts[name] = n;
      totalRows += n;
    }
    const integrity = db.prepare('PRAGMA integrity_check;').get();
    const integrityOk = String(integrity?.integrity_check || '').toLowerCase() === 'ok';
    const ipfsCids = extractIpfsCidsFromSqlite(db);
    return { rowCounts, totalRows, tableCount: tables.length, ipfsCids, integrityOk };
  } finally {
    db.close();
  }
}

function exportRemoteKv(kvNamespaceId, wranglerConfig) {
  const rawList = runWrangler([
    'kv',
    'key',
    'list',
    '--namespace-id',
    kvNamespaceId,
    '--remote',
    '--config',
    wranglerConfig
  ]);
  const listIdx = rawList.indexOf('[');
  const keys = listIdx >= 0 ? JSON.parse(rawList.slice(listIdx)) : [];
  /** @type {Array<{ name: string, expiration: number|null, metadata: any, valueBase64: string }>} */
  const entries = [];
  for (const k of Array.isArray(keys) ? keys : []) {
    const name = String(k?.name || '');
    if (!name) continue;
    const rawVal = runWrangler([
      'kv',
      'key',
      'get',
      name,
      '--namespace-id',
      kvNamespaceId,
      '--remote',
      '--config',
      wranglerConfig
    ]);
    entries.push({
      name,
      expiration: k?.expiration ?? null,
      metadata: k?.metadata ?? null,
      valueBase64: Buffer.from(rawVal, 'utf8').toString('base64')
    });
  }
  return entries;
}

function fetchD1TimeTravelBookmark(d1Name, wranglerConfig) {
  try {
    const out = runWrangler([
      'd1',
      'time-travel',
      'info',
      d1Name,
      '--remote',
      '--config',
      wranglerConfig,
      '--json'
    ]);
    const idx = out.indexOf('{');
    if (idx >= 0) {
      const parsed = JSON.parse(out.slice(idx));
      return String(parsed?.bookmark || '');
    }
    const match = out.match(/bookmark['":\s]+([0-9a-f-]{12,})/i);
    return match ? match[1] : '';
  } catch {
    return '';
  }
}

function compressBundleJsonOrSql(payloadBuf) {
  if (typeof zlib.zstdCompressSync === 'function') {
    return { compressed: zlib.zstdCompressSync(payloadBuf), ext: 'zst' };
  }
  return { compressed: zlib.gzipSync(payloadBuf, { level: 9 }), ext: 'gz' };
}

/**
 * Runs a full backup pass (works both against local SQLite and live remote Cloudflare D1/KV).
 */
export async function runDrBackup(opts) {
  const capturedAt = opts.capturedAt || new Date().toISOString();
  const compactTs = capturedAt.replace(/[-:]/g, '').replace(/\.\d+Z$/, 'Z');
  const snapshotId = opts.snapshotId || `sprayland-dr-${compactTs}`;

  let keyInfo = { ok: false, format: null, key: '' };
  if (!opts.allowUnencryptedLocalDrill) {
    keyInfo = parseBackupPublicKey(opts.publicKey);
    if (!keyInfo.ok) {
      throw new Error(`Backup aborted: ${keyInfo.error}`);
    }
  }

  fs.mkdirSync(opts.outDir, { recursive: true });
  const stageDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-dr-stage-'));
  try {
    let sqlText = '';
    let rowCounts = {};
    let totalRows = 0;
    let tableCount = 0;
    let ipfsCids = [];
    let d1Bookmark = '';
    let kvEntries = [];

    if (opts.sqlite) {
      const exported = exportLocalSqlite(opts.sqlite);
      sqlText = exported.sqlText;
      rowCounts = exported.rowCounts;
      totalRows = exported.totalRows;
      tableCount = exported.tableCount;
      ipfsCids = exported.ipfsCids;
    } else {
      const sqlOutPath = path.join(stageDir, 'd1-export.sql');
      runWrangler([
        'd1',
        'export',
        opts.d1Name,
        '--remote',
        '--config',
        opts.wranglerConfig,
        '--output',
        sqlOutPath
      ]);
      sqlText = fs.readFileSync(sqlOutPath, 'utf8');

      const sanity = validateSqlDumpSanity(sqlText);
      if (!sanity.ok) {
        throw new Error(`D1 export failed sanity check: ${sanity.errors.join('; ')}`);
      }

      const inspected = inspectSqlDumpInMemory(sqlText);
      if (!inspected.integrityOk) {
        throw new Error('Exported D1 SQL failed SQLite PRAGMA integrity_check during staging.');
      }
      rowCounts = inspected.rowCounts;
      totalRows = inspected.totalRows;
      tableCount = inspected.tableCount;
      ipfsCids = inspected.ipfsCids;

      if (!opts.skipBookmark) {
        d1Bookmark = fetchD1TimeTravelBookmark(opts.d1Name, opts.wranglerConfig);
      }
      if (!opts.skipKv && opts.kvNamespaceId) {
        kvEntries = exportRemoteKv(opts.kvNamespaceId, opts.wranglerConfig);
      }
    }

    const sanity = validateSqlDumpSanity(sqlText);
    if (!sanity.ok) {
      throw new Error(`SQL dump sanity check failed: ${sanity.errors.join('; ')}`);
    }

    const d1RawBuf = Buffer.from(sqlText, 'utf8');
    const bundlePayload = JSON.stringify({
      format: 'sprayland.dr-bundle.v1',
      snapshotId,
      capturedAt,
      commitSha: opts.commitSha || '',
      d1Bookmark,
      d1SqlBase64: d1RawBuf.toString('base64'),
      rowCounts,
      kvEntries,
      ipfsCids
    });

    const { compressed, ext } = compressBundleJsonOrSql(Buffer.from(bundlePayload, 'utf8'));
    const plainBundlePath = path.join(stageDir, `${snapshotId}.bundle.${ext}`);
    fs.writeFileSync(plainBundlePath, compressed);

    let artifactPath = '';
    let encryptionMethod = 'none-local-drill';

    if (opts.allowUnencryptedLocalDrill) {
      artifactPath = path.join(opts.outDir, `${snapshotId}.bundle.${ext}`);
      fs.copyFileSync(plainBundlePath, artifactPath);
    } else if (keyInfo.format === 'age') {
      if (!hasCommand('age')) {
        throw new Error('`age` CLI not found in PATH. Install `age` or supply a spraydr1:... native X25519 key.');
      }
      artifactPath = path.join(opts.outDir, `${snapshotId}.bundle.${ext}.age`);
      execFileSync('age', ['-r', keyInfo.key, '-o', artifactPath, plainBundlePath], { stdio: 'inherit' });
      encryptionMethod = 'age-x25519';
    } else {
      const encBuf = encryptBufferNativeX25519(compressed, keyInfo.key);
      artifactPath = path.join(opts.outDir, `${snapshotId}.bundle.${ext}.spraydr`);
      fs.writeFileSync(artifactPath, encBuf);
      encryptionMethod = 'native-x25519-aes256gcm';
    }

    const ciphertextSha256 = sha256File(artifactPath);
    const ciphertextBytes = fs.statSync(artifactPath).size;
    const shaPath = path.join(opts.outDir, `${path.basename(artifactPath)}.sha256`);
    fs.writeFileSync(shaPath, `${ciphertextSha256}  ${path.basename(artifactPath)}\n`, 'utf8');

    const publicManifest = buildPublicDrManifest({
      snapshotId,
      capturedAt,
      commitSha: opts.commitSha || '',
      retentionTier: opts.retentionTier || '6-hourly',
      encryptionMethod,
      ciphertextBytes,
      ciphertextSha256,
      d1BytesRaw: d1RawBuf.length,
      d1BytesCompressed: compressed.length,
      tableCount,
      totalRows,
      d1BookmarkHash: d1Bookmark ? sha256Text(d1Bookmark).slice(0, 16) : '',
      kvKeyCount: kvEntries.length,
      ipfsCidCount: ipfsCids.length,
      mediaObjectCount: opts.mediaObjectCount || 0,
      mediaTotalBytes: opts.mediaTotalBytes || 0,
      destinations: opts.destinations || []
    });

    const manifestPath = path.join(opts.outDir, 'manifest.public.json');
    fs.writeFileSync(manifestPath, `${JSON.stringify(publicManifest, null, 2)}\n`, 'utf8');

    return {
      snapshotId,
      artifactPath,
      shaPath,
      manifestPath,
      manifest: publicManifest
    };
  } finally {
    fs.rmSync(stageDir, { recursive: true, force: true });
  }
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  const args = parseArgs(process.argv.slice(2));
  if (args.planPrune) {
    const raw = JSON.parse(fs.readFileSync(args.planPrune, 'utf8'));
    const plan = classifyGfsRetention(raw);
    console.log(JSON.stringify(plan, null, 2));
    process.exit(0);
  }
  runDrBackup(args)
    .then((res) => {
      console.log(
        `✅ DR backup created: ${path.basename(res.artifactPath)} (${res.manifest.encryption.ciphertextBytes} bytes, sha256=${res.manifest.encryption.ciphertextSha256Short}…, tables=${res.manifest.database.tableCount}, rows=${res.manifest.database.totalRows})`
      );
      console.log(`   Public manifest: ${res.manifestPath}`);
    })
    .catch((err) => {
      console.error(`❌ ${err?.message || err}`);
      process.exit(1);
    });
}
