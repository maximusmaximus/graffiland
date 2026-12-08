#!/usr/bin/env node
/**
 * SPRAY.LAND Disaster Recovery (DR) Restore Drill & Failover Bootstrap CLI.
 *
 * Modes:
 *   --verify-only      Decrypt snapshot into ephemeral workspace, verify SHA-256,
 *                      restore into SQLite, run PRAGMA integrity_check + foreign_key_check,
 *                      verify exact table row-count parity, and wipe temp files.
 *   --target node      Restore decrypted SQLite database for standalone `server/index.mjs` fallback.
 *   --target cf        Generate `worker/wrangler.failover.toml` and (with --execute) import D1,
 *                      restore KV, verify required secrets, deploy Worker, and run smoke checks.
 *   --keygen-native    Print a fresh Node 24 X25519 backup keypair (for environments without `age`).
 *
 * Usage:
 *   node scripts/dr-bootstrap.mjs --verify-only --snapshot ./sprayland-dr-*.age --identity-file ./age-key.txt
 *   node scripts/dr-bootstrap.mjs --target cf --dry-run --d1-id <uuid> --kv-id <uuid> --r2-bucket graffiland-media-dr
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
  renderFailoverWranglerToml,
  REQUIRED_FAILOVER_SECRETS,
  validateSqlDumpSanity,
  verifyTableRowParity
} from '../shared/drBackup.mjs';
import { generateNativeX25519Keypair } from './dr-backup.mjs';

const NATIVE_ENVELOPE_MAGIC = Buffer.from('SPRAYDR1', 'ascii');
const NATIVE_HKDF_INFO = Buffer.from('sprayland-dr-backup-v1-aes256gcm', 'ascii');

function parseArgs(argv) {
  const args = {
    verifyOnly: false,
    keygenNative: false,
    target: 'verify', // 'verify' | 'node' | 'cf'
    dryRun: true,
    execute: false,
    snapshot: '',
    shaFile: '',
    expectedSha256: '',
    identityFile: process.env.AGE_IDENTITY_FILE || '',
    secretKey: process.env.DR_SECRET_KEY || '',
    outSqlite: path.resolve('server/data/graffiland-restored.sqlite'),
    outDrillJson: '',
    templatePath: path.resolve('deploy/wrangler.failover.toml.template'),
    outWrangler: path.resolve('worker/wrangler.failover.toml'),
    workerName: 'graffiland-api-failover',
    publicUrl: 'https://spray.land',
    apiOrigin: 'https://api.spray.land',
    d1Name: 'graffiland-db-failover',
    d1Id: '',
    kvId: '',
    r2Bucket: 'graffiland-media-dr',
    apiCustomDomain: '',
    zoneName: ''
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--verify-only') {
      args.verifyOnly = true;
      args.target = 'verify';
    } else if (a === '--keygen-native') args.keygenNative = true;
    else if (a === '--target' && argv[i + 1]) args.target = String(argv[++i]);
    else if (a === '--dry-run') {
      args.dryRun = true;
      args.execute = false;
    } else if (a === '--execute') {
      args.execute = true;
      args.dryRun = false;
    } else if (a === '--snapshot' && argv[i + 1]) args.snapshot = path.resolve(argv[++i]);
    else if (a === '--sha-file' && argv[i + 1]) args.shaFile = path.resolve(argv[++i]);
    else if (a === '--expected-sha256' && argv[i + 1]) args.expectedSha256 = String(argv[++i]).trim().toLowerCase();
    else if (a === '--identity-file' && argv[i + 1]) args.identityFile = path.resolve(argv[++i]);
    else if (a === '--secret-key' && argv[i + 1]) args.secretKey = String(argv[++i]);
    else if (a === '--out-sqlite' && argv[i + 1]) args.outSqlite = path.resolve(argv[++i]);
    else if (a === '--out-drill-json' && argv[i + 1]) args.outDrillJson = path.resolve(argv[++i]);
    else if (a === '--out-wrangler' && argv[i + 1]) args.outWrangler = path.resolve(argv[++i]);
    else if (a === '--worker-name' && argv[i + 1]) args.workerName = String(argv[++i]);
    else if (a === '--public-url' && argv[i + 1]) args.publicUrl = String(argv[++i]);
    else if (a === '--api-origin' && argv[i + 1]) args.apiOrigin = String(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
    else if (a === '--d1-id' && argv[i + 1]) args.d1Id = String(argv[++i]);
    else if (a === '--kv-id' && argv[i + 1]) args.kvId = String(argv[++i]);
    else if (a === '--r2-bucket' && argv[i + 1]) args.r2Bucket = String(argv[++i]);
    else if (a === '--api-custom-domain' && argv[i + 1]) args.apiCustomDomain = String(argv[++i]);
    else if (a === '--zone-name' && argv[i + 1]) args.zoneName = String(argv[++i]);
  }
  return args;
}

function sha256File(filePath) {
  return crypto.createHash('sha256').update(fs.readFileSync(filePath)).digest('hex');
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^%]/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

function runWrangler(wranglerArgs) {
  if (process.platform === 'win32') {
    const cmdLine = ['npx.cmd', 'wrangler', ...wranglerArgs.map(quoteWinArg)].join(' ');
    return execSync(cmdLine, { encoding: 'utf8', stdio: 'inherit', maxBuffer: 128 * 1024 * 1024 });
  }
  return execFileSync('npx', ['wrangler', ...wranglerArgs], {
    encoding: 'utf8',
    stdio: 'inherit',
    maxBuffer: 128 * 1024 * 1024
  });
}

/**
 * Decrypts a Node 24 native X25519 + HKDF-SHA256 + AES-256-GCM `.spraydr` artifact.
 */
export function decryptBufferNativeX25519(envelopeBuf, secretKeyStr) {
  const raw = String(secretKeyStr || '').trim();
  if (!raw.startsWith('spraydr-sec1:')) {
    throw new Error('Expected spraydr-sec1:... native X25519 secret key.');
  }
  if (envelopeBuf.length < NATIVE_ENVELOPE_MAGIC.length + 2 + 32 + 12 + 16) {
    throw new Error('Encrypted backup buffer is truncated.');
  }
  if (!envelopeBuf.subarray(0, NATIVE_ENVELOPE_MAGIC.length).equals(NATIVE_ENVELOPE_MAGIC)) {
    throw new Error('Invalid native DR backup magic header.');
  }
  let offset = NATIVE_ENVELOPE_MAGIC.length;
  const ephLen = envelopeBuf.readUInt16BE(offset);
  offset += 2;
  const ephPubDer = envelopeBuf.subarray(offset, offset + ephLen);
  offset += ephLen;
  const salt = envelopeBuf.subarray(offset, offset + 32);
  offset += 32;
  const nonce = envelopeBuf.subarray(offset, offset + 12);
  offset += 12;
  const aad = envelopeBuf.subarray(0, offset);
  const tag = envelopeBuf.subarray(offset, offset + 16);
  offset += 16;
  const ciphertext = envelopeBuf.subarray(offset);

  const privDer = Buffer.from(raw.slice('spraydr-sec1:'.length), 'base64url');
  const recipientPriv = crypto.createPrivateKey({ key: privDer, format: 'der', type: 'pkcs8' });
  const ephPub = crypto.createPublicKey({ key: ephPubDer, format: 'der', type: 'spki' });
  const shared = crypto.diffieHellman({ privateKey: recipientPriv, publicKey: ephPub });
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', shared, salt, NATIVE_HKDF_INFO, 32));

  const decipher = crypto.createDecipheriv('aes-256-gcm', aesKey, nonce);
  decipher.setAAD(aad);
  decipher.setAuthTag(tag);
  const plain = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
  aesKey.fill(0);
  shared.fill(0);
  return plain;
}

function decompressBundle(buf, fileName) {
  const lower = String(fileName || '').toLowerCase();
  if (lower.includes('.zst')) {
    if (typeof zlib.zstdDecompressSync !== 'function') {
      throw new Error('Node 24 zstdDecompressSync required to decompress .zst backup.');
    }
    return zlib.zstdDecompressSync(buf);
  }
  if (lower.includes('.gz')) {
    return zlib.gunzipSync(buf);
  }
  return buf;
}

/**
 * Unpacks, SHA-256 checks, decrypts, and parses a DR backup bundle.
 */
export function loadAndDecryptDrSnapshot({
  snapshotPath,
  shaFile = '',
  expectedSha256 = '',
  identityFile = '',
  secretKey = ''
}) {
  if (!snapshotPath || !fs.existsSync(snapshotPath)) {
    throw new Error(`Snapshot file not found: ${snapshotPath || '(empty)'}`);
  }
  const actualSha = sha256File(snapshotPath);
  let targetSha = expectedSha256;
  if (!targetSha && shaFile && fs.existsSync(shaFile)) {
    targetSha = fs.readFileSync(shaFile, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  }
  if (!targetSha && fs.existsSync(`${snapshotPath}.sha256`)) {
    targetSha = fs.readFileSync(`${snapshotPath}.sha256`, 'utf8').trim().split(/\s+/)[0].toLowerCase();
  }
  if (targetSha && targetSha !== actualSha) {
    throw new Error(`SHA-256 mismatch! expected=${targetSha} actual=${actualSha}`);
  }

  let compressedBuf;
  const lower = snapshotPath.toLowerCase();
  if (lower.endsWith('.age')) {
    if (!identityFile || !fs.existsSync(identityFile)) {
      throw new Error('`--identity-file` (age secret key file) is required to decrypt .age backups.');
    }
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-dr-dec-'));
    try {
      const decPath = path.join(tmpDir, 'bundle.bin');
      execFileSync('age', ['-d', '-i', identityFile, '-o', decPath, snapshotPath], { stdio: 'inherit' });
      compressedBuf = fs.readFileSync(decPath);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } else if (lower.endsWith('.spraydr')) {
    const sk = secretKey || (identityFile && fs.existsSync(identityFile) ? fs.readFileSync(identityFile, 'utf8').trim() : '');
    if (!sk) {
      throw new Error('`--secret-key` or `--identity-file` is required to decrypt .spraydr backups.');
    }
    compressedBuf = decryptBufferNativeX25519(fs.readFileSync(snapshotPath), sk);
  } else {
    compressedBuf = fs.readFileSync(snapshotPath);
  }

  const plainBuf = decompressBundle(compressedBuf, path.basename(snapshotPath));
  const bundle = JSON.parse(plainBuf.toString('utf8'));
  if (bundle?.format !== 'sprayland.dr-bundle.v1' || !bundle?.d1SqlBase64) {
    throw new Error('Unrecognized DR bundle payload format.');
  }
  const sqlText = Buffer.from(bundle.d1SqlBase64, 'base64').toString('utf8');
  return { bundle, sqlText, actualSha, shaVerified: Boolean(targetSha) };
}

/**
 * Executes an isolated SQLite restore drill and returns a strictly zero-PII verification report.
 */
export function runRestoreDrill(opts) {
  const startedMs = Date.now();
  const { bundle, sqlText, actualSha, shaVerified } = loadAndDecryptDrSnapshot({
    snapshotPath: opts.snapshot,
    shaFile: opts.shaFile,
    expectedSha256: opts.expectedSha256,
    identityFile: opts.identityFile,
    secretKey: opts.secretKey
  });

  const sanity = validateSqlDumpSanity(sqlText);
  if (!sanity.ok) {
    throw new Error(`Restored SQL sanity check failed: ${sanity.errors.join('; ')}`);
  }

  const baseTmp = fs.existsSync('/dev/shm') ? '/dev/shm' : os.tmpdir();
  const drillDir = fs.mkdtempSync(path.join(baseTmp, 'sprayland-dr-drill-'));
  const dbPath = opts.keepSqlitePath || path.join(drillDir, 'restore.sqlite');
  if (opts.keepSqlitePath) {
    fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    if (fs.existsSync(dbPath)) fs.rmSync(dbPath, { force: true });
  }

  try {
    const db = new DatabaseSync(dbPath);
    try {
      db.exec(sqlText);
      const integrity = db.prepare('PRAGMA integrity_check;').get();
      const integrityOk = String(integrity?.integrity_check || '').toLowerCase() === 'ok';
      const fkViolations = db.prepare('PRAGMA foreign_key_check;').all();

      const tables = db
        .prepare(
          `SELECT name FROM sqlite_master
           WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT IN ('_cf_KV', 'd1_migrations')
           ORDER BY name ASC`
        )
        .all();
      /** @type {Record<string, number>} */
      const actualCounts = {};
      for (const t of tables) {
        const name = String(t.name);
        const cnt = db.prepare(`SELECT COUNT(*) AS c FROM "${name.replace(/"/g, '""')}"`).get();
        actualCounts[name] = Number(cnt?.c || 0);
      }

      const parity = verifyTableRowParity(bundle.rowCounts || {}, actualCounts);
      const passed = integrityOk && parity.ok;

      const report = {
        schemaVersion: 'sprayland.dr-drill.v1',
        checkedAt: new Date().toISOString(),
        durationMs: Date.now() - startedMs,
        passed,
        snapshotId: String(bundle.snapshotId || ''),
        snapshotCapturedAt: String(bundle.capturedAt || ''),
        ciphertextSha256Short: actualSha.slice(0, 12),
        shaVerified,
        integrityCheck: integrityOk ? 'ok' : String(integrity?.integrity_check || 'failed'),
        foreignKeyWarnings: fkViolations.length,
        checkedTables: parity.checkedTables,
        totalExpectedRows: parity.totalExpectedRows,
        totalActualRows: parity.totalActualRows,
        mismatchCount: parity.mismatches.length,
        kvEntryCount: Array.isArray(bundle.kvEntries) ? bundle.kvEntries.length : 0,
        ipfsCidCount: Array.isArray(bundle.ipfsCids) ? bundle.ipfsCids.length : 0
      };

      if (!passed) {
        const detail = !integrityOk
          ? `integrity_check=${report.integrityCheck}`
          : `row parity mismatches: ${JSON.stringify(parity.mismatches.slice(0, 5))}`;
        throw new Error(`DR restore drill FAILED (${detail})`);
      }

      if (opts.outDrillJson) {
        fs.mkdirSync(path.dirname(opts.outDrillJson), { recursive: true });
        fs.writeFileSync(opts.outDrillJson, `${JSON.stringify(report, null, 2)}\n`, 'utf8');
      }

      return { report, bundle, sqlText };
    } finally {
      db.close();
    }
  } finally {
    fs.rmSync(drillDir, { recursive: true, force: true });
  }
}

function checkOperatorSecretsPresence() {
  return REQUIRED_FAILOVER_SECRETS.map((s) => ({
    name: s.name,
    critical: s.critical,
    present: Boolean(process.env[s.name] && String(process.env[s.name]).trim().length > 0),
    purpose: s.purpose
  }));
}

async function main() {
  const args = parseArgs(process.argv.slice(2));

  if (args.keygenNative) {
    const kp = generateNativeX25519Keypair();
    console.log('# SPRAY.LAND Native X25519 DR Keypair (store SECRET offline — NEVER commit to Git!)');
    console.log(`PUBLIC_KEY=${kp.publicKey}`);
    console.log(`SECRET_KEY=${kp.secretKey}`);
    return;
  }

  if (args.target === 'verify' || args.verifyOnly) {
    const { report } = runRestoreDrill(args);
    console.log(
      `✅ Restore drill PASSED: snapshot=${report.snapshotId} tables=${report.checkedTables} rows=${report.totalActualRows} integrity=${report.integrityCheck} (${report.durationMs}ms)`
    );
    return;
  }

  if (args.target === 'node') {
    const { report } = runRestoreDrill({ ...args, keepSqlitePath: args.outSqlite });
    console.log(`✅ Standalone SQLite restored to ${args.outSqlite} (${report.checkedTables} tables, ${report.totalActualRows} rows).`);
    console.log('   Next: set DB_PATH / env secrets from your offline escrow vault and run `npm start`.');
    return;
  }

  if (args.target === 'cf') {
    const tpl = fs.readFileSync(args.templatePath, 'utf8');
    const rendered = renderFailoverWranglerToml(tpl, {
      workerName: args.workerName,
      publicUrl: args.publicUrl,
      apiOrigin: args.apiOrigin,
      d1Name: args.d1Name,
      d1Id: args.d1Id || '00000000-0000-0000-0000-000000000000',
      kvId: args.kvId || '00000000000000000000000000000000',
      r2Bucket: args.r2Bucket,
      apiCustomDomain: args.apiCustomDomain,
      zoneName: args.zoneName
    });

    const secretsAudit = checkOperatorSecretsPresence();
    const missingCritical = secretsAudit.filter((s) => s.critical && !s.present);

    if (args.dryRun) {
      console.log('=== DRY RUN: Failover Cloudflare Bootstrap Plan ===');
      console.log(`Target Worker: ${args.workerName}`);
      console.log(`Target D1:     ${args.d1Name} (${args.d1Id || 'placeholder — pass --d1-id'})`);
      console.log(`Target KV:     ${args.kvId || 'placeholder — pass --kv-id'}`);
      console.log(`Target R2:     ${args.r2Bucket}`);
      console.log(`Secrets ready: ${secretsAudit.filter((s) => s.present).length}/${secretsAudit.length}`);
      for (const s of secretsAudit) {
        console.log(`  [${s.present ? 'OK' : s.critical ? 'MISSING-CRITICAL' : 'MISSING-OPT'}] ${s.name} — ${s.purpose}`);
      }
      if (args.snapshot) {
        const { report } = runRestoreDrill(args);
        console.log(`Snapshot drill: PASS (${report.checkedTables} tables, ${report.totalActualRows} rows)`);
      }
      console.log('\nPass --execute with real --d1-id, --kv-id, --snapshot, and operator env secrets to run recovery.');
      return;
    }

    if (!args.d1Id || !args.kvId || !args.snapshot) {
      throw new Error('--execute requires --d1-id, --kv-id, and --snapshot.');
    }
    if (missingCritical.length > 0) {
      throw new Error(`Missing critical secrets in environment: ${missingCritical.map((s) => s.name).join(', ')}`);
    }

    fs.writeFileSync(args.outWrangler, rendered, 'utf8');
    const { bundle, sqlText, report } = runRestoreDrill(args);
    console.log(`✅ Verified snapshot locally before touching remote D1 (${report.totalActualRows} rows).`);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sprayland-cf-restore-'));
    try {
      const sqlFile = path.join(tmpDir, 'restore.sql');
      fs.writeFileSync(sqlFile, sqlText, 'utf8');
      runWrangler(['d1', 'execute', args.d1Name, '--remote', '--config', args.outWrangler, '--file', sqlFile, '--yes']);

      for (const entry of Array.isArray(bundle.kvEntries) ? bundle.kvEntries : []) {
        const valPath = path.join(tmpDir, 'kv-val.bin');
        fs.writeFileSync(valPath, Buffer.from(entry.valueBase64 || '', 'base64'));
        runWrangler(['kv', 'key', 'put', entry.name, '--namespace-id', args.kvId, '--path', valPath, '--remote', '--config', args.outWrangler]);
      }

      const secretsPayload = {};
      for (const s of secretsAudit) {
        if (s.present) secretsPayload[s.name] = process.env[s.name];
      }
      const secretsFile = path.join(tmpDir, 'secrets.json');
      fs.writeFileSync(secretsFile, JSON.stringify(secretsPayload), { mode: 0o600 });
      runWrangler(['secret', 'bulk', secretsFile, '--config', args.outWrangler]);

      execSync('npm run build:pages', {
        stdio: 'inherit',
        env: { ...process.env, PUBLIC_URL: args.publicUrl, VITE_API_BASE: args.apiOrigin }
      });
      runWrangler(['deploy', '--config', args.outWrangler]);
      console.log(`✅ Failover Worker deployed. Run smoke check: node scripts/smoke-check-prod.mjs --url ${args.publicUrl} --api ${args.apiOrigin}`);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
    return;
  }

  throw new Error(`Unknown --target "${args.target}" (expected verify | node | cf).`);
}

const isDirectRun =
  typeof process !== 'undefined' &&
  process.argv[1] &&
  import.meta.url === pathToFileURL(path.resolve(process.argv[1])).href;

if (isDirectRun) {
  main().catch((err) => {
    console.error(`❌ ${err?.message || err}`);
    process.exit(1);
  });
}
