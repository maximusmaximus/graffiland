#!/usr/bin/env node
/**
 * SPRAY.LAND Testnet -> Mainnet Genesis Snapshot Exporter (Schema v2).
 *
 * Projects strictly non-PII public columns from Cloudflare D1 (remote) or local SQLite,
 * pins the live Robinhood Chain Testnet tip block (number + hash), captures Land Deeds,
 * Camera Snapshots, First-Spark co-curators, Land Volume altitude datum, sculpture layers,
 * EIP-191 payout address proofs, and open marketplace listings, computes SHA-256 + sorted-pair
 * Merkle root, runs a fail-closed zero-PII audit, optionally probes IPFS metadata reachability,
 * writes versioned local outputs + optional public mirror folder (e.g. sprayland-snapshot repo),
 * and optionally uploads to private Cloudflare R2 storage.
 *
 * Usage:
 *   node scripts/export-testnet-snapshot.mjs
 *   node scripts/export-testnet-snapshot.mjs --tier built --out-public ../sprayland-snapshot/snapshots/testnet-preview
 *   node scripts/export-testnet-snapshot.mjs --tier built --enforce-verified-payouts --check-ipfs --upload-r2
 *   node scripts/export-testnet-snapshot.mjs --only-onchain
 */
import { execFileSync, execSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';
import {
  auditSnapshotZeroPii,
  buildFreezeListingsSql,
  buildMainnetGenesisSnapshot,
  computeSnapshotMerkleTree,
  renderMainnetReadinessMarkdown
} from '../shared/mainnetSnapshot.mjs';

function parseArgs(argv) {
  const args = {
    tier: 'built', // 'built' | 'permanent' | 'all-active'
    includeSimulatedWithIpfs: true,
    enforceVerifiedPayouts: false,
    checkIpfs: false,
    ipfsGateway: process.env.IPFS_GATEWAY_URL || 'https://gateway.pinata.cloud/ipfs',
    skipAnchor: false,
    sqlite: '',
    outDir: path.resolve('snapshots'),
    outPublic: '',
    uploadR2: false,
    r2Bucket: 'graffiland-media',
    wranglerConfig: path.resolve('worker/wrangler.toml'),
    d1Name: 'graffiland-db'
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--tier' && argv[i + 1]) args.tier = String(argv[++i]);
    else if (a === '--only-onchain') args.includeSimulatedWithIpfs = false;
    else if (a === '--include-simulated') args.includeSimulatedWithIpfs = true;
    else if (a === '--enforce-verified-payouts') args.enforceVerifiedPayouts = true;
    else if (a === '--check-ipfs') args.checkIpfs = true;
    else if (a === '--ipfs-gateway' && argv[i + 1]) args.ipfsGateway = String(argv[++i]);
    else if (a === '--skip-anchor') args.skipAnchor = true;
    else if (a === '--sqlite' && argv[i + 1]) args.sqlite = path.resolve(argv[++i]);
    else if (a === '--out-dir' && argv[i + 1]) args.outDir = path.resolve(argv[++i]);
    else if (a === '--out-public' && argv[i + 1]) args.outPublic = path.resolve(argv[++i]);
    else if (a === '--upload-r2') args.uploadR2 = true;
    else if (a === '--r2-bucket' && argv[i + 1]) args.r2Bucket = String(argv[++i]);
    else if (a === '--d1-name' && argv[i + 1]) args.d1Name = String(argv[++i]);
  }
  return args;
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

function parseWranglerJson(raw) {
  const s = String(raw || '').trim();
  const idx = s.indexOf('[');
  if (idx < 0) throw new Error(`Wrangler did not emit JSON array: ${s.slice(0, 200)}`);
  return JSON.parse(s.slice(idx));
}

function queryRemoteD1(sql, args, { optional = false } = {}) {
  try {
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
    const parsed = parseWranglerJson(raw);
    return Array.isArray(parsed) && parsed[0]?.results ? parsed[0].results : [];
  } catch (err) {
    if (optional) return [];
    throw err;
  }
}

const SQL_QUERIES = {
  // Strictly project non-PII columns — NEVER select email or encrypted_wallet_json!
  users:
    'SELECT id, username, profile_public, wallet_address, custom_payout_address, user_number, created_at FROM users;',
  payoutAddressProofs: 'SELECT user_id, address, verified_at FROM payout_address_proofs;',
  parcels:
    'SELECT parcel_id, geohash, center_lat, center_lng, first_claimant_sub, first_claimant_address, latest_claimant_address, sculpture_count, updated_at FROM land_parcels;',
  stewardStates:
    'SELECT parcel_id, steward_sub, steward_address, steward_type, status, claimed_at, lease_expires_at, awakened_at, last_human_interaction_at, last_human_interaction_type, inactivity_expires_at, had_human_interaction, first_human_sub, first_human_address FROM land_steward_state;',
  volumes:
    'SELECT parcel_id, center_lat, center_lng, width_meters, depth_meters, height_meters, z_scale, rotation_deg, base_altitude_m, anchor_altitude_msl_m, altitude_accuracy_m, altitude_source FROM land_volumes;',
  curations:
    'SELECT parcel_id, owner_sub, custom_name, curation_note, featured_sculpture_id FROM parcel_curations;',
  settings:
    'SELECT parcel_id, allow_agent_erase, allow_contributor_edits, freeze_placements, require_approval FROM land_settings;',
  contributors:
    'SELECT parcel_id, contributor_sub, contributor_address, can_edit_sculptures, created_at FROM land_contributors;',
  sculptures:
    'SELECT id, parcel_id, title, description, creator_sub, creator_name, recipient_address, lat, lng, altitude, geohash, place_name, country, voxel_count, pol_score, proof_hash, preview_data_url, ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid, ipfs_gateway_url, chain_id, chain_name, contract_address, token_id, tx_hash, simulated_chain, royalty_bps, royalty_receiver, hidden, created_at FROM sculptures WHERE hidden = 0;',
  sculptureModels:
    'SELECT sculpture_id, parcel_id, model_format, mime_type, model_url, model_cid, byte_length, scale, rotation_y FROM sculpture_models;',
  sculptureAnchors: 'SELECT sculpture_id, dx, dy, dz, yaw FROM sculpture_anchors;',
  sculptureLayers:
    'SELECT sculpture_id, parcel_id, layer_role, quest_id, plinth_slot_id, agent_name, qual_contributor FROM sculpture_layers;',
  landDeeds:
    'SELECT parcel_id, token_id, contract_address, chain_id, chain_name, owner_sub, owner_address, original_steward_address, tx_hash, metadata_uri, simulated, mint_trigger, minted_at FROM land_deed_nfts;',
  cameraSnapshots:
    'SELECT id, user_sub, username, parcel_id, land_name, sculpture_id, model_name, lat, lng, ipfs_image_cid, ipfs_metadata_cid, contract_address, chain_id, chain_name, token_id, tx_hash, simulated_chain, royalty_bps, deleted, created_at FROM camera_snapshots WHERE deleted = 0;',
  openMarket:
    "SELECT COUNT(*) AS cnt FROM marketplace_listings WHERE status IN ('active', 'open');",
  openLandMarket:
    "SELECT COUNT(*) AS cnt FROM land_marketplace_listings WHERE status IN ('active', 'open');"
};

function queryAllTablesFromRemoteD1(args) {
  return {
    users: queryRemoteD1(SQL_QUERIES.users, args),
    payoutAddressProofs: queryRemoteD1(SQL_QUERIES.payoutAddressProofs, args, { optional: true }),
    parcels: queryRemoteD1(SQL_QUERIES.parcels, args),
    stewardStates: queryRemoteD1(SQL_QUERIES.stewardStates, args),
    volumes: queryRemoteD1(SQL_QUERIES.volumes, args),
    curations: queryRemoteD1(SQL_QUERIES.curations, args),
    settings: queryRemoteD1(SQL_QUERIES.settings, args),
    contributors: queryRemoteD1(SQL_QUERIES.contributors, args),
    sculptures: queryRemoteD1(SQL_QUERIES.sculptures, args),
    sculptureModels: queryRemoteD1(SQL_QUERIES.sculptureModels, args),
    sculptureAnchors: queryRemoteD1(SQL_QUERIES.sculptureAnchors, args),
    sculptureLayers: queryRemoteD1(SQL_QUERIES.sculptureLayers, args, { optional: true }),
    landDeeds: queryRemoteD1(SQL_QUERIES.landDeeds, args, { optional: true }),
    cameraSnapshots: queryRemoteD1(SQL_QUERIES.cameraSnapshots, args, { optional: true }),
    openMarketplaceListingsCount: Number(
      queryRemoteD1(SQL_QUERIES.openMarket, args, { optional: true })[0]?.cnt || 0
    ),
    openLandListingsCount: Number(
      queryRemoteD1(SQL_QUERIES.openLandMarket, args, { optional: true })[0]?.cnt || 0
    )
  };
}

function queryAllTablesFromSqlite(sqlitePath) {
  const db = new DatabaseSync(sqlitePath, { readOnly: true });
  const safeAll = (sql) => {
    try {
      return db.prepare(sql).all();
    } catch {
      return [];
    }
  };
  try {
    return {
      users: safeAll(SQL_QUERIES.users),
      payoutAddressProofs: safeAll(SQL_QUERIES.payoutAddressProofs),
      parcels: safeAll(SQL_QUERIES.parcels),
      stewardStates: safeAll(SQL_QUERIES.stewardStates),
      volumes: safeAll(SQL_QUERIES.volumes),
      curations: safeAll(SQL_QUERIES.curations),
      settings: safeAll(SQL_QUERIES.settings),
      contributors: safeAll(SQL_QUERIES.contributors),
      sculptures: safeAll(SQL_QUERIES.sculptures),
      sculptureModels: safeAll(SQL_QUERIES.sculptureModels),
      sculptureAnchors: safeAll(SQL_QUERIES.sculptureAnchors),
      sculptureLayers: safeAll(SQL_QUERIES.sculptureLayers),
      landDeeds: safeAll(SQL_QUERIES.landDeeds),
      cameraSnapshots: safeAll(SQL_QUERIES.cameraSnapshots),
      openMarketplaceListingsCount: Number(safeAll(SQL_QUERIES.openMarket)[0]?.cnt || 0),
      openLandListingsCount: Number(safeAll(SQL_QUERIES.openLandMarket)[0]?.cnt || 0)
    };
  } finally {
    db.close();
  }
}

async function fetchTestnetAnchor(skip) {
  if (skip) return { sourceAnchor: null, gasPriceGwei: 0.1 };
  const testnetRpc = process.env.ROBINHOOD_TESTNET_RPC || ROBINHOOD_NETWORKS.testnet.rpcUrl;
  const mainnetRpc = process.env.ROBINHOOD_MAINNET_RPC || ROBINHOOD_NETWORKS.mainnet.rpcUrl;
  let sourceAnchor = null;
  let gasPriceGwei = 0.1;
  try {
    const provider = new ethers.JsonRpcProvider(testnetRpc, ROBINHOOD_NETWORKS.testnet.chainId);
    const block = await provider.getBlock('latest');
    if (block) {
      sourceAnchor = {
        blockNumber: Number(block.number),
        blockHash: String(block.hash || ''),
        blockTimestamp: block.timestamp ? new Date(Number(block.timestamp) * 1000).toISOString() : '',
        contractAddresses: {
          nft: String(process.env.ROBINHOOD_CONTRACT_ADDRESS || ''),
          landDeed: String(process.env.ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS || ''),
          snapshotNft: String(process.env.ROBINHOOD_SNAPSHOT_CONTRACT_ADDRESS || ''),
          royaltyRouter: String(process.env.ROBINHOOD_ROYALTY_ROUTER_ADDRESS || ''),
          marketplace: String(process.env.ROBINHOOD_MARKETPLACE_ADDRESS || ''),
          landTreasury: String(process.env.ROBINHOOD_TREASURY_CONTRACT_ADDRESS || '')
        }
      };
    }
  } catch (err) {
    console.warn(`[snapshot] Could not fetch testnet tip block anchor: ${err?.message || err}`);
  }
  try {
    const mProvider = new ethers.JsonRpcProvider(mainnetRpc, ROBINHOOD_NETWORKS.mainnet.chainId);
    const feeData = await mProvider.getFeeData();
    const wei = feeData.maxFeePerGas || feeData.gasPrice;
    if (wei && wei > 0n) {
      gasPriceGwei = Number(ethers.formatUnits(wei, 'gwei'));
    }
  } catch {
    // keep conservative default 0.1 gwei
  }
  return { sourceAnchor, gasPriceGwei };
}

async function probeIpfsPins(snapshot, gatewayBase) {
  const primary = String(gatewayBase || '').replace(/\/+$/, '');
  const cids = new Set();
  for (const p of snapshot.parcels) {
    if (!p.includedForGenesis) continue;
    for (const s of p.sculptures) {
      if (s.includedForGenesis === false) continue;
      if (s.ipfsMetadataCid) cids.add(s.ipfsMetadataCid);
    }
  }
  for (const c of snapshot.cameraSnapshots || []) {
    if (c.includedForGenesis && c.ipfsMetadataCid) cids.add(c.ipfsMetadataCid);
  }
  const cidList = Array.from(cids);

  // Fast authenticated path: query Pinata pinList directly (avoids public gateway 429 limits)
  const pinataJwt = String(process.env.PINATA_JWT || '').trim();
  if (pinataJwt) {
    const pinned = new Set();
    let offset = 0;
    let apiOk = true;
    while (true) {
      const res = await fetch(
        `https://api.pinata.cloud/data/pinList?status=pinned&pageLimit=1000&pageOffset=${offset}`,
        { headers: { Authorization: `Bearer ${pinataJwt}` } }
      );
      if (!res.ok) {
        apiOk = false;
        console.warn(`[snapshot] Pinata pinList HTTP ${res.status}; falling back to multi-gateway HEAD probes.`);
        break;
      }
      const data = await res.json();
      const rows = Array.isArray(data?.rows) ? data.rows : [];
      for (const row of rows) {
        if (row?.ipfs_pin_hash) pinned.add(String(row.ipfs_pin_hash));
      }
      if (rows.length < 1000) break;
      offset += 1000;
    }
    if (apiOk) {
      const brokenCids = cidList.filter((cid) => !pinned.has(cid)).map((cid) => ({ cid, reason: 'not_in_pinata_pinlist' }));
      return { method: 'pinata_pinlist', checked: cidList.length, verified: cidList.length - brokenCids.length, brokenCount: brokenCids.length, brokenCids };
    }
  }

  // Fallback: bounded-concurrency rotation across public IPFS gateways
  const gateways = Array.from(
    new Set(['https://ipfs.io/ipfs', 'https://dweb.link/ipfs', 'https://4everland.io/ipfs', primary].filter(Boolean))
  );
  const brokenCids = [];
  let verified = 0;
  let cursor = 0;
  const probeOne = async (cid, startIdx) => {
    let lastError = 'unreachable';
    for (let g = 0; g < gateways.length; g += 1) {
      const gw = gateways[(startIdx + g) % gateways.length];
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 8000);
      try {
        const res = await fetch(`${gw}/${cid}`, { method: 'HEAD', redirect: 'follow', signal: controller.signal });
        clearTimeout(timer);
        if (res.ok) {
          verified += 1;
          return;
        }
        lastError = `${gw} HTTP ${res.status}`;
      } catch (err) {
        clearTimeout(timer);
        lastError = `${gw} ${err?.name || 'error'}`;
      }
    }
    brokenCids.push({ cid, error: lastError });
  };
  const concurrency = Math.min(8, Math.max(1, cidList.length));
  await Promise.all(
    Array.from({ length: concurrency }, (_, w) =>
      (async () => {
        while (cursor < cidList.length) {
          const i = cursor;
          cursor += 1;
          await probeOne(cidList[i], (w + i) % gateways.length);
        }
      })()
    )
  );
  return { method: 'multi_gateway_head', checked: cidList.length, verified, brokenCount: brokenCids.length, brokenCids };
}

function sha256File(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function writePublicBundle(dir, snapshot, merkle, mdBody) {
  fs.mkdirSync(dir, { recursive: true });
  const manifest = {
    schemaVersion: snapshot.schemaVersion,
    capturedAt: snapshot.capturedAt,
    sourceNetwork: snapshot.sourceNetwork,
    targetNetwork: snapshot.targetNetwork,
    sourceAnchor: snapshot.sourceAnchor,
    inclusionMode: snapshot.inclusionMode,
    includeSimulatedWithIpfs: snapshot.includeSimulatedWithIpfs,
    manifestSha256: snapshot.manifestSha256,
    merkleRoot: snapshot.merkleRoot,
    merkleAlgorithm: snapshot.merkleAlgorithm,
    merkleLeafCount: snapshot.merkleLeafCount,
    summary: snapshot.summary,
    readiness: {
      readyForMainnetGenesis: snapshot.readiness.readyForMainnetGenesis,
      blockersCount: snapshot.readiness.blockers.length,
      warningsCount: snapshot.readiness.warnings.length,
      metrics: snapshot.readiness.metrics
    }
  };
  const merkleDoc = {
    algorithm: merkle.algorithm,
    root: merkle.root,
    leafCount: merkle.leafCount,
    leafFormat: 'sha256("leaf:" + stableStringify({assetId,assetType,metadataUri,parcelId,recipientAddress}))',
    nodeFormat: 'sha256("node:" + min(left,right) + ":" + max(left,right))',
    proofs: merkle.proofs
  };
  const files = {
    'manifest.json': `${JSON.stringify(manifest, null, 2)}\n`,
    'snapshot.json': `${JSON.stringify(snapshot, null, 2)}\n`,
    'merkle-root.json': `${JSON.stringify(merkleDoc, null, 2)}\n`,
    'readiness-report.md': mdBody
  };
  const checksumLines = [];
  for (const [name, body] of Object.entries(files)) {
    fs.writeFileSync(path.join(dir, name), body, 'utf8');
    checksumLines.push(`${sha256File(Buffer.from(body, 'utf8'))}  ${name}`);
  }
  fs.writeFileSync(path.join(dir, 'SHA256SUMS.txt'), `${checksumLines.join('\n')}\n`, 'utf8');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  console.log(
    `[snapshot] Exporting ${args.sqlite ? `local SQLite (${args.sqlite})` : `remote D1 (${args.d1Name})`} (tier="${args.tier}", includeSimulatedWithIpfs=${args.includeSimulatedWithIpfs})...`
  );

  const tables = args.sqlite
    ? queryAllTablesFromSqlite(args.sqlite)
    : queryAllTablesFromRemoteD1(args);

  const { sourceAnchor, gasPriceGwei } = await fetchTestnetAnchor(args.skipAnchor);

  const snapshot = await buildMainnetGenesisSnapshot({
    sourceNetwork: 'testnet',
    targetNetwork: 'mainnet',
    inclusionMode: args.tier,
    includeSimulatedWithIpfs: args.includeSimulatedWithIpfs,
    enforceVerifiedPayouts: args.enforceVerifiedPayouts,
    sourceAnchor,
    gasPriceGwei,
    ...tables
  });

  if (args.checkIpfs) {
    console.log(`[snapshot] Probing IPFS metadata reachability via ${args.ipfsGateway}...`);
    const ipfsAudit = await probeIpfsPins(snapshot, args.ipfsGateway);
    snapshot.ipfsAudit = ipfsAudit;
    console.log(`[snapshot] IPFS audit: checked=${ipfsAudit.checked}, broken=${ipfsAudit.brokenCount}`);
  }

  const piiAudit = auditSnapshotZeroPii(snapshot);
  if (!piiAudit.clean) {
    throw new Error(`Fail-closed zero-PII audit failed: ${piiAudit.issues.join('; ')}`);
  }

  const merkle = await computeSnapshotMerkleTree(snapshot, { includeProofs: true });

  fs.mkdirSync(args.outDir, { recursive: true });
  const stamp = snapshot.capturedAt.replace(/[:.]/g, '-');
  const versionedJsonPath = path.join(args.outDir, `mainnet-genesis-snapshot-${stamp}.json`);
  const latestJsonPath = path.join(args.outDir, 'mainnet-genesis-latest.json');
  const merklePath = path.join(args.outDir, 'mainnet-genesis-merkle.json');
  const reportMdPath = path.join(args.outDir, 'mainnet-genesis-report.md');
  const freezeSqlPath = path.join(args.outDir, 'mainnet-freeze-listings.sql');

  const jsonBody = `${JSON.stringify(snapshot, null, 2)}\n`;
  const mdBody = renderMainnetReadinessMarkdown(snapshot);

  fs.writeFileSync(versionedJsonPath, jsonBody, 'utf8');
  fs.writeFileSync(latestJsonPath, jsonBody, 'utf8');
  fs.writeFileSync(merklePath, `${JSON.stringify(merkle, null, 2)}\n`, 'utf8');
  fs.writeFileSync(reportMdPath, mdBody, 'utf8');
  fs.writeFileSync(freezeSqlPath, buildFreezeListingsSql({ frozenAt: snapshot.capturedAt }), 'utf8');

  if (args.outPublic) {
    writePublicBundle(args.outPublic, snapshot, merkle, mdBody);
    console.log(`[snapshot] Wrote verifiable public bundle to ${args.outPublic}`);
  }

  console.log(`[snapshot] Wrote ${versionedJsonPath}`);
  console.log(`[snapshot] Wrote ${latestJsonPath}`);
  console.log(`[snapshot] Wrote ${merklePath}`);
  console.log(`[snapshot] Wrote ${reportMdPath}`);
  console.log(`[snapshot] Wrote ${freezeSqlPath}`);
  console.log(
    `[snapshot] Summary: ${snapshot.summary.eligibleParcelsCount}/${snapshot.summary.totalParcelsScanned} parcels, ${snapshot.summary.eligibleSculpturesCount} sculptures (${snapshot.summary.eligibleSculpturesOnChainCount} on-chain + ${snapshot.summary.eligibleSculpturesSimulatedCount} pre-chain), ${snapshot.summary.eligibleLandDeedsCount} land deeds, ${snapshot.summary.eligibleCameraSnapshotsCount} camera snapshots, ${snapshot.summary.uniqueRecipientWallets} unique wallets`
  );
  console.log(`[snapshot] SHA-256:     ${snapshot.manifestSha256}`);
  console.log(`[snapshot] Merkle Root: ${snapshot.merkleRoot} (${snapshot.merkleLeafCount} leaves)`);
  console.log(
    `[snapshot] Readiness:   ${snapshot.readiness.readyForMainnetGenesis ? 'READY (0 blockers)' : `BLOCKED (${snapshot.readiness.blockers.length} blockers)`}`
  );

  if (args.uploadR2) {
    const r2Key = `snapshots/mainnet-genesis-snapshot-${stamp}.json`;
    const r2LatestKey = 'snapshots/mainnet-genesis-latest.json';
    console.log(`[snapshot] Archiving snapshot to private R2 ${args.r2Bucket}/${r2Key}...`);
    runWrangler([
      'r2',
      'object',
      'put',
      `${args.r2Bucket}/${r2Key}`,
      '--remote',
      '--file',
      versionedJsonPath,
      '--content-type',
      'application/json'
    ]);
    runWrangler([
      'r2',
      'object',
      'put',
      `${args.r2Bucket}/${r2LatestKey}`,
      '--remote',
      '--file',
      latestJsonPath,
      '--content-type',
      'application/json'
    ]);
    console.log(`[snapshot] Archived to R2: ${args.r2Bucket}/${r2Key} and ${r2LatestKey}`);
  }
}

main().catch((err) => {
  console.error('[snapshot] Failed:', err?.message || err);
  process.exit(1);
});
