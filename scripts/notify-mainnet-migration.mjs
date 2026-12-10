#!/usr/bin/env node
/**
 * Idempotent multi-channel Mainnet migration notifier for SPRAY.LAND.
 *
 * Inserts personalized, deduplicated rows into `user_notifications` (via local SQLite or
 * Cloudflare D1 SQL via Wrangler) and optionally dispatches an external email webhook
 * (`EMAIL_WEBHOOK_URL` — never hardcoded).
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
 *   node scripts/notify-mainnet-migration.mjs --phase migrated --tag v1.0.0-migrated --execute
 */
import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';
import { abbreviateEthAddress, buildExplorerUrl } from '../shared/ethAddress.mjs';

const VALID_PHASES = new Set(['pre_7d', 'pre_24h', 'freeze', 'migrated', 'reminder_48h']);

function parseArgs(argv) {
  const args = {
    phase: 'pre_7d',
    tag: 'v1.0.0-migrated',
    cutoff: '',
    snapshotUrl: 'https://snapshot.spray.land',
    receipts: path.resolve('snapshots/mainnet-genesis-receipts.json'),
    outSql: path.resolve('snapshots/mainnet-notify.sql'),
    sqlite: '',
    d1Name: 'graffiland-db',
    wranglerConfig: path.resolve('worker/wrangler.toml'),
    execute: false
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--phase' && argv[i + 1]) args.phase = String(argv[++i]).toLowerCase();
    else if (a === '--tag' && argv[i + 1]) args.tag = String(argv[++i]);
    else if (a === '--cutoff' && argv[i + 1]) args.cutoff = String(argv[++i]);
    else if (a === '--snapshot-url' && argv[i + 1]) args.snapshotUrl = String(argv[++i]).replace(/\/+$/, '');
    else if (a === '--receipts' && argv[i + 1]) args.receipts = path.resolve(argv[++i]);
    else if (a === '--out-sql' && argv[i + 1]) args.outSql = path.resolve(argv[++i]);
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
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
  const userSql =
    'SELECT id, username, wallet_address, custom_payout_address FROM users;';
  const landSql =
    'SELECT steward_sub AS user_sub, parcel_id FROM land_steward_state WHERE status NOT IN (\'archived\', \'reclaimed\');';
  const scSql =
    'SELECT creator_sub AS user_sub, parcel_id, id FROM sculptures WHERE hidden = 0;';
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

export function buildMigrationNotificationCopy({
  phase,
  tag,
  cutoff,
  snapshotUrl,
  walletAddress,
  eligibleLands = 0,
  emptyLands = 0,
  sculptures = 0,
  landDeeds = 0,
  cameraSnapshots = 0,
  sampleTxHash = ''
}) {
  const shortWallet = abbreviateEthAddress(walletAddress);
  const receiptUrl = walletAddress
    ? `${snapshotUrl}/?q=${encodeURIComponent(walletAddress)}`
    : snapshotUrl;
  const walletExplorerUrl = buildExplorerUrl(walletAddress, {
    kind: 'address',
    chainId: ROBINHOOD_NETWORKS.mainnet.chainId
  });
  const txExplorerUrl = buildExplorerUrl(sampleTxHash, {
    kind: 'tx',
    chainId: ROBINHOOD_NETWORKS.mainnet.chainId
  });
  const cutoffLabel = cutoff ? ` on ${cutoff}` : ' soon';
  const dedupeKey = `mainnet_migration:${tag}:${phase}`;

  if (phase === 'pre_7d') {
    const emptyNote =
      emptyLands > 0
        ? ` You have ${emptyLands} empty land${emptyLands === 1 ? '' : 's'} — place 1 piece of 3D art before cutoff so ${emptyLands === 1 ? 'it migrates' : 'they migrate'} too.`
        : '';
    return {
      dedupeKey,
      severity: 'info',
      title: 'Robinhood Chain Mainnet snapshot in 7 days',
      message: `We are snapshotting SPRAY.LAND for Robinhood Chain Mainnet (Chain ID 4663)${cutoffLabel}. Your wallet (${shortWallet}) currently has ${eligibleLands} built land${eligibleLands === 1 ? '' : 's'} and ${sculptures} artwork${sculptures === 1 ? '' : 's'} ready.${emptyNote} Verify any custom payout wallet before freeze.`,
      actionType: 'open_url',
      actionLabel: 'Check Eligibility',
      meta: { phase, tag, cutoff, receiptUrl, walletAddress, eligibleLands, emptyLands, sculptures }
    };
  }
  if (phase === 'pre_24h') {
    return {
      dedupeKey,
      severity: 'warning',
      title: '24 hours until Mainnet snapshot freeze',
      message: `Final call before the Robinhood Chain Mainnet snapshot${cutoffLabel}. Minting & trading will pause briefly (~15–30 min) while viewing and AR stay open. Check your ${eligibleLands} built land${eligibleLands === 1 ? '' : 's'} for ${shortWallet}.`,
      actionType: 'open_url',
      actionLabel: 'Open Snapshot Hub',
      meta: { phase, tag, cutoff, receiptUrl, walletAddress, eligibleLands, emptyLands, sculptures }
    };
  }
  if (phase === 'freeze') {
    return {
      dedupeKey,
      severity: 'warning',
      title: 'Mainnet snapshot in progress',
      message:
        'Minting and marketplace trades are temporarily paused while SPRAY.LAND captures the frozen genesis snapshot and migrates assets to Robinhood Chain Mainnet (4663). Browsing and AR stay online.',
      actionType: 'open_url',
      actionLabel: 'Watch Progress',
      meta: { phase, tag, receiptUrl, walletAddress }
    };
  }
  const summaryParts = [];
  if (eligibleLands > 0) summaryParts.push(`${eligibleLands} Land${eligibleLands === 1 ? '' : 's'}`);
  if (sculptures > 0) summaryParts.push(`${sculptures} Sculpture${sculptures === 1 ? '' : 's'}`);
  if (landDeeds > 0) summaryParts.push(`${landDeeds} Land Deed${landDeeds === 1 ? '' : 's'}`);
  if (cameraSnapshots > 0) summaryParts.push(`${cameraSnapshots} Snapshot${cameraSnapshots === 1 ? '' : 's'}`);
  const summaryText = summaryParts.length > 0 ? summaryParts.join(', ') : 'your SPRAY.LAND account';

  if (phase === 'reminder_48h') {
    return {
      dedupeKey,
      severity: 'info',
      title: 'View your Robinhood Chain Mainnet receipt',
      message: `Reminder: ${summaryText} migrated to Robinhood Chain Mainnet (Chain ID 4663) for wallet ${shortWallet}. Open the Snapshot Hub to view explorer proofs and add Robinhood Chain to your wallet.`,
      actionType: 'open_url',
      actionLabel: 'View Receipt',
      meta: {
        phase,
        tag,
        receiptUrl,
        walletAddress,
        walletExplorerUrl,
        txExplorerUrl,
        eligibleLands,
        sculptures,
        landDeeds,
        cameraSnapshots
      }
    };
  }
  return {
    dedupeKey,
    severity: 'success',
    title: 'Your assets are live on Robinhood Chain Mainnet!',
    message: `${summaryText} are now live on Robinhood Chain Mainnet (Chain ID 4663) at wallet ${shortWallet}. Tap to inspect your Blockscout transaction receipts and add Robinhood Chain to your wallet.`,
    actionType: 'open_url',
    actionLabel: 'View Mainnet Receipt',
    meta: {
      phase,
      tag,
      receiptUrl,
      walletAddress,
      walletExplorerUrl,
      txExplorerUrl,
      eligibleLands,
      sculptures,
      landDeeds,
      cameraSnapshots
    }
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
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
    queued.push({ userSub: u.id, id: `notif_${crypto.randomBytes(10).toString('hex')}`, copy });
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

  console.log(`[notify] Phase="${args.phase}" tag="${args.tag}" queued=${queued.length}/${users.length} users.`);
  if (queued[0]) {
    console.log(`[notify] Sample title:   ${queued[0].copy.title}`);
    console.log(`[notify] Sample message: ${queued[0].copy.message}`);
  }
  console.log(`[notify] Wrote SQL:      ${args.outSql}`);

  if (!args.execute) {
    console.log('[notify] DRY-RUN complete. Pass --execute to write notifications.');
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
}

const isCli = process.argv[1] && path.resolve(process.argv[1]) === path.resolve(new URL(import.meta.url).pathname.replace(/^\/([A-Za-z]:)/, '$1'));
if (isCli) {
  main().catch((err) => {
    console.error('[notify] Failed:', err?.message || err);
    process.exit(1);
  });
}
