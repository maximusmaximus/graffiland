#!/usr/bin/env node
/**
 * Idempotent multi-channel Mainnet migration notifier for SPRAY.LAND.
 *
 * 1. In-app notifications: inserts personalized, deduplicated rows into `user_notifications`
 *    (via local SQLite or remote Cloudflare D1 via Wrangler).
 * 2. Optional transactional email via Cloudflare Email Sending REST API (`--send-email`):
 *    reads `CLOUDFLARE_ACCOUNT_ID` and `CLOUDFLARE_API_TOKEN` from environment (never hardcoded),
 *    and queries `users.email` ONLY when `--send-email` is explicitly supplied.
 *    (Email addresses are NEVER written into `mainnet-notify.sql`.)
 *
 * Phases:
 *   - pre_7d       : 7-day warning (cutoff date, empty-land reminder, payout wallet check)
 *   - pre_24h      : 24-hour final call
 *   - freeze       : Cutover freeze active (viewing/AR remain open)
 *   - migrated     : Personalized "Your assets are now live on Robinhood Chain (4663)!"
 *   - reminder_48h : Follow-up only for users who have not read their `migrated` notice
 *
 * Usage:
 *   node scripts/notify-mainnet-migration.mjs --phase pre_7d --cutoff "2026-12-20T18:00:00Z" --dry-run
 *   node scripts/notify-mainnet-migration.mjs --phase pre_7d --send-email --test-to you@example.com --execute
 *   node scripts/notify-mainnet-migration.mjs --phase migrated --tag v1.0.0-migrated --send-email --execute
 */
import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import dotenv from 'dotenv';
import {
  buildMigrationEmailContent,
  buildMigrationNotificationCopy,
  DEFAULT_EMAIL_FROM_ADDRESS,
  DEFAULT_EMAIL_FROM_NAME,
  DEFAULT_SNAPSHOT_HUB_URL,
  isValidEmailAddress,
  sendViaCloudflareEmailRest,
  VALID_MIGRATION_PHASES
} from '../shared/emailService.mjs';

dotenv.config({ quiet: true });

export { buildMigrationNotificationCopy };

const VALID_PHASES = new Set(VALID_MIGRATION_PHASES);

function parseArgs(argv) {
  const args = {
    phase: 'pre_7d',
    tag: 'v1.0.0-migrated',
    cutoff: '',
    snapshotUrl: DEFAULT_SNAPSHOT_HUB_URL,
    receipts: path.resolve('snapshots/mainnet-genesis-receipts.json'),
    outSql: path.resolve('snapshots/mainnet-notify.sql'),
    sqlite: '',
    d1Name: 'graffiland-db',
    wranglerConfig: path.resolve('worker/wrangler.toml'),
    sendEmail: false,
    fromAddress: process.env.EMAIL_FROM_ADDRESS || DEFAULT_EMAIL_FROM_ADDRESS,
    fromName: process.env.EMAIL_FROM_NAME || DEFAULT_EMAIL_FROM_NAME,
    replyTo: process.env.EMAIL_REPLY_TO || '',
    testTo: '',
    emailLimit: 0,
    execute: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--phase' && argv[i + 1]) args.phase = String(argv[++i]).toLowerCase();
    else if (a === '--tag' && argv[i + 1]) args.tag = String(argv[++i]);
    else if (a === '--cutoff' && argv[i + 1]) args.cutoff = String(argv[++i]);
    else if (a === '--snapshot-url' && argv[i + 1]) {
      args.snapshotUrl = String(argv[++i]).replace(/\/+$/, '');
    } else if (a === '--receipts' && argv[i + 1]) args.receipts = path.resolve(argv[++i]);
    else if (a === '--out-sql' && argv[i + 1]) args.outSql = path.resolve(argv[++i]);
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
    else if (a === '--send-email') args.sendEmail = true;
    else if (a === '--from' && argv[i + 1]) args.fromAddress = String(argv[++i]).trim();
    else if (a === '--from-name' && argv[i + 1]) args.fromName = String(argv[++i]).trim();
    else if (a === '--reply-to' && argv[i + 1]) args.replyTo = String(argv[++i]).trim();
    else if (a === '--test-to' && argv[i + 1]) args.testTo = String(argv[++i]).trim();
    else if (a === '--email-limit' && argv[i + 1]) args.emailLimit = Math.max(0, Number(argv[++i]) || 0);
    else if (a === '--execute') args.execute = true;
    else if (a === '--dry-run') args.execute = false;
  }
  if (!VALID_PHASES.has(args.phase)) {
    throw new Error(`Invalid --phase "${args.phase}". Use one of: ${Array.from(VALID_PHASES).join(', ')}`);
  }
  return args;
}

function sqlEscape(val) {
  return String(val ?? '').replace(/'/g, "''");
}

function quoteWinArg(arg) {
  const s = String(arg);
  if (!/[\s"&|<>^%]/.test(s)) return s;
  return `"${s.replace(/"/g, '\\"')}"`;
}

function runWrangler(wranglerArgs) {
  if (process.platform === 'win32') {
    const cmdLine = ['npx.cmd', 'wrangler', ...wranglerArgs.map(quoteWinArg)].join(' ');
    return execSync(cmdLine, { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  }
  return execFileSync('npx', ['wrangler', ...wranglerArgs], {
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024
  });
}

function queryRemoteD1(sql, args) {
  const raw = runWrangler([
    'd1',
    'execute',
    args.d1Name,
    '--remote',
    '--config',
    args.wranglerConfig,
    '--json',
    '--command',
    sql
  ]);
  const idx = raw.indexOf('[');
  const parsed = idx >= 0 ? JSON.parse(raw.slice(idx)) : [];
  return Array.isArray(parsed) && parsed[0]?.results ? parsed[0].results : [];
}

function loadUsersAndCounts(args) {
  // Never project users.email unless --send-email was explicitly passed.
  const userSql = args.sendEmail
    ? 'SELECT id, username, email, wallet_address, custom_payout_address FROM users;'
    : 'SELECT id, username, wallet_address, custom_payout_address FROM users;';
  const landSql =
    "SELECT steward_sub AS user_sub, parcel_id FROM land_steward_state WHERE status NOT IN ('archived', 'reclaimed');";
  const scSql = 'SELECT creator_sub AS user_sub, parcel_id, id FROM sculptures WHERE hidden = 0;';
  const existingSql = `SELECT user_sub, dedupe_key, read_at FROM user_notifications WHERE dedupe_key LIKE 'mainnet_migration:${sqlEscape(args.tag)}:%';`;

  if (args.sqlite) {
    const db = new DatabaseSync(args.sqlite, { readOnly: true });
    try {
      const safe = (s) => {
        try {
          return db.prepare(s).all();
        } catch {
          return [];
        }
      };
      return {
        users: safe(userSql),
        lands: safe(landSql),
        sculptures: safe(scSql),
        existing: safe(existingSql)
      };
    } finally {
      db.close();
    }
  }
  return {
    users: queryRemoteD1(userSql, args),
    lands: queryRemoteD1(landSql, args),
    sculptures: queryRemoteD1(scSql, args),
    existing: queryRemoteD1(existingSql, args)
  };
}

async function sendEmailWithRetry(accountId, apiToken, message, attempts = 3) {
  let last = null;
  for (let i = 1; i <= attempts; i += 1) {
    last = await sendViaCloudflareEmailRest({ accountId, apiToken, message });
    if (last.ok || !last.retryable) return last;
    if (i < attempts) {
      await new Promise((r) => setTimeout(r, i * 1500));
    }
  }
  return last;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const accountId = String(process.env.CLOUDFLARE_ACCOUNT_ID || '').trim();
  const apiToken = String(process.env.CLOUDFLARE_API_TOKEN || '').trim();

  // Safe single-recipient smoke test without reading all user emails or writing DB notifications
  if (args.testTo) {
    if (!isValidEmailAddress(args.testTo)) {
      throw new Error(`Invalid --test-to email address: "${args.testTo}"`);
    }
    const sampleCopy = buildMigrationNotificationCopy({
      phase: args.phase,
      tag: args.tag,
      cutoff: args.cutoff,
      snapshotUrl: args.snapshotUrl,
      walletAddress: '0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5',
      eligibleLands: 2,
      emptyLands: 1,
      sculptures: 5
    });
    const emailMsg = buildMigrationEmailContent(sampleCopy, {
      recipientEmail: args.testTo,
      fromAddress: args.fromAddress,
      fromName: args.fromName,
      replyTo: args.replyTo
    });
    console.log(`[notify:test] From:    ${emailMsg.fromName} <${emailMsg.fromAddress}>`);
    console.log(`[notify:test] Subject: ${emailMsg.subject}`);
    if (!args.execute) {
      console.log('');
      console.log(emailMsg.text);
      console.log('\n[notify:test] DRY-RUN complete. Pass --execute (with CLOUDFLARE_ACCOUNT_ID & CLOUDFLARE_API_TOKEN) to send.');
      return;
    }
    const res = await sendEmailWithRetry(accountId, apiToken, emailMsg);
    if (!res.ok) {
      throw new Error(`Cloudflare Email Sending failed (${res.code}): ${res.error}`);
    }
    console.log(`[notify:test] Sent preview email (messageId=${res.messageId || 'ok'}).`);
    return;
  }

  const { users, lands, sculptures, existing } = loadUsersAndCounts(args);
  const receipts = fs.existsSync(args.receipts)
    ? JSON.parse(fs.readFileSync(args.receipts, 'utf8'))
    : null;

  const sentSet = new Set(existing.map((e) => `${e.user_sub}::${e.dedupe_key}`));
  const readMigratedSet = new Set(
    existing
      .filter((e) => e.dedupe_key === `mainnet_migration:${args.tag}:migrated` && String(e.read_at || '').trim())
      .map((e) => e.user_sub)
  );

  const artCountByParcel = new Map();
  const scByUser = new Map();
  for (const s of sculptures) {
    const pid = String(s.parcel_id || '').toUpperCase();
    artCountByParcel.set(pid, (artCountByParcel.get(pid) || 0) + 1);
    scByUser.set(s.user_sub, (scByUser.get(s.user_sub) || 0) + 1);
  }
  const landsByUser = new Map();
  for (const l of lands) {
    if (!landsByUser.has(l.user_sub)) landsByUser.set(l.user_sub, []);
    landsByUser.get(l.user_sub).push(String(l.parcel_id || '').toUpperCase());
  }

  const nowIso = new Date().toISOString();
  const queued = [];
  for (const u of users) {
    const walletAddress = String(u.custom_payout_address || u.wallet_address || '').trim();
    const walletLower = walletAddress.toLowerCase();
    const userLands = landsByUser.get(u.id) || [];
    const builtLands = userLands.filter((pid) => (artCountByParcel.get(pid) || 0) > 0).length;
    const emptyLands = userLands.length - builtLands;

    let scCount = scByUser.get(u.id) || 0;
    let deedCount = 0;
    let snapCount = 0;
    let sampleTxHash = '';

    if (receipts && walletLower) {
      const mSc = (receipts.sculptures || []).filter(
        (r) => String(r.recipientAddress || '').toLowerCase() === walletLower
      );
      const mDeeds = (receipts.landDeeds || []).filter(
        (r) => String(r.ownerAddress || '').toLowerCase() === walletLower
      );
      const mSnaps = (receipts.cameraSnapshots || []).filter(
        (r) => String(r.recipientAddress || '').toLowerCase() === walletLower
      );
      if (args.phase === 'migrated' || args.phase === 'reminder_48h') {
        scCount = mSc.length;
        deedCount = mDeeds.length;
        snapCount = mSnaps.length;
        sampleTxHash = mSc[0]?.mainnetTxHash || mDeeds[0]?.mainnetTxHash || mSnaps[0]?.mainnetTxHash || '';
      }
    }

    if (args.phase === 'reminder_48h' && readMigratedSet.has(u.id)) continue;

    const copy = buildMigrationNotificationCopy({
      phase: args.phase,
      tag: args.tag,
      cutoff: args.cutoff,
      snapshotUrl: args.snapshotUrl,
      walletAddress,
      eligibleLands: builtLands,
      emptyLands,
      sculptures: scCount,
      landDeeds: deedCount,
      cameraSnapshots: snapCount,
      sampleTxHash
    });

    if (sentSet.has(`${u.id}::${copy.dedupeKey}`)) continue;
    queued.push({
      userSub: u.id,
      email: args.sendEmail ? String(u.email || '').trim() : '',
      id: `notif_${crypto.randomBytes(10).toString('hex')}`,
      copy
    });
  }

  const sqlLines = [
    `-- SPRAY.LAND Mainnet Migration Notifications (${args.phase}, tag=${args.tag})`,
    `-- Generated At: ${nowIso}`,
    `-- Recipients queued: ${queued.length} (deduplicated against existing user_notifications)`,
    ''
  ];
  for (const item of queued) {
    const c = item.copy;
    sqlLines.push(
      `INSERT INTO user_notifications (id, user_sub, category, severity, title, message, parcel_id, sculpture_id, action_type, action_label, meta_json, read_at, dedupe_key, created_at) VALUES ('${sqlEscape(item.id)}', '${sqlEscape(item.userSub)}', 'mainnet_migration', '${sqlEscape(c.severity)}', '${sqlEscape(c.title)}', '${sqlEscape(c.message)}', '', '', '${sqlEscape(c.actionType)}', '${sqlEscape(c.actionLabel)}', '${sqlEscape(JSON.stringify(c.meta))}', '', '${sqlEscape(c.dedupeKey)}', '${sqlEscape(nowIso)}');`
    );
  }

  fs.mkdirSync(path.dirname(args.outSql), { recursive: true });
  fs.writeFileSync(args.outSql, `${sqlLines.join('\n')}\n`, 'utf8');

  const validEmailsCount = args.sendEmail
    ? queued.filter((q) => isValidEmailAddress(q.email)).length
    : 0;
  console.log(
    `[notify] Phase="${args.phase}" tag="${args.tag}" queued=${queued.length}/${users.length} users${args.sendEmail ? ` (${validEmailsCount} valid emails via Cloudflare Email Sending from ${args.fromAddress})` : ''}.`
  );
  if (queued[0]) {
    console.log(`[notify] Sample title:   ${queued[0].copy.title}`);
    console.log(`[notify] Sample message: ${queued[0].copy.message}`);
  }
  console.log(`[notify] Wrote SQL:      ${args.outSql}`);

  if (!args.execute) {
    console.log('[notify] DRY-RUN complete. Pass --execute to write notifications / send emails.');
    return;
  }

  if (queued.length === 0) {
    console.log('[notify] Nothing new to deliver (all recipients already notified).');
    return;
  }

  if (args.sqlite) {
    const db = new DatabaseSync(args.sqlite);
    try {
      db.exec('BEGIN;');
      db.exec(sqlLines.join('\n'));
      db.exec('COMMIT;');
    } finally {
      db.close();
    }
    console.log(`[notify] Inserted ${queued.length} notification(s) into ${args.sqlite}.`);
  } else {
    runWrangler([
      'd1',
      'execute',
      args.d1Name,
      '--remote',
      '--config',
      args.wranglerConfig,
      '--file',
      args.outSql,
      '--yes'
    ]);
    console.log(`[notify] Inserted ${queued.length} notification(s) into remote D1 ${args.d1Name}.`);
  }

  if (args.sendEmail) {
    if (!accountId || !apiToken) {
      throw new Error(
        'In-app notifications were inserted, but --send-email requires CLOUDFLARE_ACCOUNT_ID and CLOUDFLARE_API_TOKEN.'
      );
    }
    let sent = 0;
    let failed = 0;
    const targets = queued.filter((q) => isValidEmailAddress(q.email));
    const capped = args.emailLimit > 0 ? targets.slice(0, args.emailLimit) : targets;
    for (const item of capped) {
      const emailMsg = buildMigrationEmailContent(item.copy, {
        recipientEmail: item.email,
        fromAddress: args.fromAddress,
        fromName: args.fromName,
        replyTo: args.replyTo
      });
      const res = await sendEmailWithRetry(accountId, apiToken, emailMsg);
      if (res.ok) sent += 1;
      else {
        failed += 1;
        console.warn(`[notify:email] Failed for user ${item.userSub} (${res.code}): ${res.error}`);
      }
      await new Promise((r) => setTimeout(r, 150));
    }
    console.log(`[notify:email] Done via Cloudflare Email Sending: sent=${sent}, failed=${failed}.`);
  }
}

const isCli =
  process.argv[1] &&
  path.resolve(process.argv[1]) ===
    path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  main().catch((err) => {
    console.error('[notify] Failed:', err?.message || err);
    process.exit(1);
  });
}
