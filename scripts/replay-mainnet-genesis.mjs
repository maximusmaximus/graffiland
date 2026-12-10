#!/usr/bin/env node
/**
 * Idempotent Robinhood Chain Mainnet Genesis Replay CLI (v2).
 *
 * Replays:
 *   1. GraffilandNFT.mintSculpture (GLAND) for every eligible sculpture (including pre-chain with valid IPFS)
 *   2. GraffilandNFT.activateLandByHuman for every permanent_irl parcel
 *   3. GraffilandLandDeed.mintAwakenedLandDeed / mintLandDeed (SLAND) for every eligible Land Deed
 *   4. GraffilandSnapshotNFT.mintSnapshot (SSNAP) for every eligible Camera Snapshot NFT
 *
 * Double-mint safety:
 *   Before broadcasting, scans prior on-chain events from each contract's deployBlockNumber and merges
 *   them with the local durable checkpoint file (`mainnet-replay-state.json`).
 *
 * Emits:
 *   - snapshots/mainnet-replay-state.json
 *   - snapshots/mainnet-genesis-receipts.json (zero-PII; ready to publish to sprayland-snapshot/receipts/)
 *   - snapshots/mainnet-db-remap.sql (provenance-preserving D1 remap preserving testnet_* columns)
 *   - snapshots/mainnet-db-rollback.sql (emergency rollback from preserved testnet_* columns)
 *
 * Usage:
 *   npm run mainnet:replay:dry
 *   ROBINHOOD_NETWORK=mainnet node scripts/replay-mainnet-genesis.mjs --manifest deployments/mainnet-4663.json --execute --confirm-mainnet-chain-4663
 */
import fs from 'node:fs';
import path from 'node:path';
import dotenv from 'dotenv';
import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS } from '../shared/constants.mjs';
import {
  buildMainnetRemapSql,
  buildMainnetRollbackSql,
  ELIGIBILITY_TIERS,
  verifySnapshotIntegrity
} from '../shared/mainnetSnapshot.mjs';

dotenv.config();

const NFT_GENESIS_ABI = [
  'function mintSculpture(address recipient, string metadataURI, bytes32 landParcelId, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6) external returns (uint256 tokenId)',
  'function activateLandByHuman(bytes32 landParcelId, address firstHumanArtist, bytes32 proofOfLocationHash) external',
  'event SculptureMinted(uint256 indexed tokenId, address indexed recipient, bytes32 indexed landParcelId, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6, string metadataURI)',
  'event LandAwakened(bytes32 indexed landParcelId, address indexed steward, address indexed firstHumanArtist, bytes32 proofOfLocationHash)'
];

const LAND_DEED_ABI = [
  'function mintLandDeed(address recipient, bytes32 landParcelId, string metadataURI, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6) external returns (uint256 tokenId)',
  'function mintAwakenedLandDeed(address recipient, address firstSparkAwakener, bytes32 landParcelId, string metadataURI, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6) external returns (uint256 tokenId)',
  'event LandDeedMinted(uint256 indexed tokenId, address indexed recipient, bytes32 indexed landParcelId, bytes32 proofOfLocationHash, int32 latE6, int32 lngE6, string metadataURI)'
];

const SNAPSHOT_NFT_ABI = [
  'function mintSnapshot(address recipient, string metadataURI, bytes32 landParcelId, bytes32 sculptureIdHash, int32 latE6, int32 lngE6) external returns (uint256 tokenId)',
  'event SnapshotMinted(uint256 indexed tokenId, address indexed recipient, bytes32 indexed landParcelId, bytes32 sculptureIdHash, int32 latE6, int32 lngE6, string metadataURI)'
];

function parseArgs(argv) {
  const args = {
    snapshot: path.resolve('snapshots/mainnet-genesis-latest.json'),
    manifest: '',
    state: path.resolve('snapshots/mainnet-replay-state.json'),
    receiptsOut: path.resolve('snapshots/mainnet-genesis-receipts.json'),
    sqlOut: path.resolve('snapshots/mainnet-db-remap.sql'),
    rollbackSqlOut: path.resolve('snapshots/mainnet-db-rollback.sql'),
    snapshotTag: 'v1.0.0-migrated',
    network: String(process.env.ROBINHOOD_NETWORK || 'mainnet').toLowerCase(),
    execute: false,
    confirmMainnet: false,
    skipChainHydrate: false,
    limit: 0
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--snapshot' && argv[i + 1]) args.snapshot = path.resolve(argv[++i]);
    else if (a === '--manifest' && argv[i + 1]) args.manifest = path.resolve(argv[++i]);
    else if (a === '--state' && argv[i + 1]) args.state = path.resolve(argv[++i]);
    else if (a === '--receipts-out' && argv[i + 1]) args.receiptsOut = path.resolve(argv[++i]);
    else if (a === '--sql-out' && argv[i + 1]) args.sqlOut = path.resolve(argv[++i]);
    else if (a === '--rollback-sql-out' && argv[i + 1]) args.rollbackSqlOut = path.resolve(argv[++i]);
    else if (a === '--tag' && argv[i + 1]) args.snapshotTag = String(argv[++i]);
    else if (a === '--network' && argv[i + 1]) args.network = String(argv[++i]).toLowerCase();
    else if (a === '--execute') args.execute = true;
    else if (a === '--dry-run') args.execute = false;
    else if (a === '--confirm-mainnet-chain-4663') args.confirmMainnet = true;
    else if (a === '--skip-chain-hydrate') args.skipChainHydrate = true;
    else if (a === '--limit' && argv[i + 1]) args.limit = Math.max(0, Number(argv[++i]) || 0);
  }
  return args;
}

function loadJsonIfExists(filePath) {
  if (!filePath || !fs.existsSync(filePath)) return null;
  return JSON.parse(fs.readFileSync(filePath, 'utf8'));
}

function saveJson(filePath, data) {
  fs.mkdirSync(path.dirname(filePath), { recursive: true });
  fs.writeFileSync(filePath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
}

function resolveContracts(manifest) {
  return {
    nft: String(process.env.ROBINHOOD_CONTRACT_ADDRESS || manifest?.contracts?.nft?.address || '').trim(),
    nftDeployBlock: Number(manifest?.contracts?.nft?.deployBlockNumber || 0),
    landDeed: String(
      process.env.ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS || manifest?.contracts?.landDeed?.address || ''
    ).trim(),
    landDeedDeployBlock: Number(manifest?.contracts?.landDeed?.deployBlockNumber || 0),
    snapshotNft: String(
      process.env.ROBINHOOD_SNAPSHOT_CONTRACT_ADDRESS || manifest?.contracts?.snapshotNft?.address || ''
    ).trim(),
    snapshotDeployBlock: Number(manifest?.contracts?.snapshotNft?.deployBlockNumber || 0)
  };
}

async function queryLogsChunked(contract, filter, fromBlock, toBlock, step = 10_000) {
  const logs = [];
  for (let start = Math.max(0, fromBlock); start <= toBlock; start += step) {
    const end = Math.min(toBlock, start + step - 1);
    const batch = await contract.queryFilter(filter, start, end);
    logs.push(...batch);
  }
  return logs;
}

async function withRetry(fn, label, attempts = 3) {
  let lastErr;
  for (let i = 1; i <= attempts; i += 1) {
    try {
      return await fn();
    } catch (err) {
      lastErr = err;
      if (i < attempts) {
        const waitMs = i * 2500;
        console.warn(`[replay] ${label} attempt ${i} failed (${err?.shortMessage || err?.message}); retrying in ${waitMs}ms...`);
        await new Promise((r) => setTimeout(r, waitMs));
      }
    }
  }
  throw lastErr;
}

function writeOutputs(args, net, snapshot, contracts, state) {
  const mintedRecords = Object.values(state.mintedSculptures);
  const awakenedRecords = Object.values(state.awakenedParcels);
  const deedRecords = Object.values(state.mintedLandDeeds);
  const snapshotRecords = Object.values(state.mintedCameraSnapshots);

  const receiptsBundle = {
    schemaVersion: 'sprayland.mainnet-receipts.v1',
    snapshotSchemaVersion: snapshot.schemaVersion,
    snapshotManifestSha256: snapshot.manifestSha256,
    snapshotMerkleRoot: snapshot.merkleRoot || '',
    snapshotTag: args.snapshotTag,
    generatedAt: new Date().toISOString(),
    sourceChainId: snapshot.sourceNetwork?.chainId || 46630,
    targetChainId: net.chainId,
    targetNetworkName: net.name,
    explorerUrl: net.explorerUrl,
    contracts: {
      nft: contracts.nft,
      landDeed: contracts.landDeed,
      snapshotNft: contracts.snapshotNft
    },
    counts: {
      sculptures: mintedRecords.length,
      landAwakenings: awakenedRecords.length,
      landDeeds: deedRecords.length,
      cameraSnapshots: snapshotRecords.length
    },
    sculptures: mintedRecords,
    landAwakenings: awakenedRecords,
    landDeeds: deedRecords,
    cameraSnapshots: snapshotRecords
  };
  saveJson(args.receiptsOut, receiptsBundle);

  const remapSql = buildMainnetRemapSql({
    contractAddress: contracts.nft,
    landDeedContractAddress: contracts.landDeed,
    snapshotContractAddress: contracts.snapshotNft,
    chainId: net.chainId,
    chainName: net.name,
    snapshotTag: args.snapshotTag,
    mintedRecords,
    deedRecords,
    snapshotRecords,
    awakenedRecords
  });
  fs.writeFileSync(args.sqlOut, remapSql, 'utf8');

  const rollbackSql = buildMainnetRollbackSql({ snapshotTag: args.snapshotTag });
  fs.writeFileSync(args.rollbackSqlOut, rollbackSql, 'utf8');
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const net = ROBINHOOD_NETWORKS[args.network];
  if (!net) throw new Error(`Unknown network "${args.network}". Use "testnet" or "mainnet".`);

  const snapshot = loadJsonIfExists(args.snapshot);
  if (!snapshot) {
    throw new Error(`Snapshot file not found: ${args.snapshot}. Run \`npm run snapshot:testnet\` first.`);
  }
  const integrity = await verifySnapshotIntegrity(snapshot);
  if (!integrity.valid) {
    throw new Error(`Snapshot integrity verification FAILED: ${integrity.reason}`);
  }
  if (!snapshot.readiness?.readyForMainnetGenesis) {
    throw new Error(
      `Snapshot is BLOCKED (${snapshot.readiness?.blockers?.length || 0} blockers):\n- ${(snapshot.readiness?.blockers || []).join('\n- ')}`
    );
  }

  const manifestPath = args.manifest || path.resolve(`deployments/${net.key}-${net.chainId}.json`);
  const manifest = loadJsonIfExists(manifestPath);
  const contracts = resolveContracts(manifest);
  const rpcUrl =
    net.key === 'mainnet'
      ? process.env.ROBINHOOD_MAINNET_RPC || net.rpcUrl
      : process.env.ROBINHOOD_TESTNET_RPC || net.rpcUrl;

  const prevState = loadJsonIfExists(args.state);
  const state = {
    schemaVersion: 'sprayland.replay-state.v2',
    snapshotManifestSha256: snapshot.manifestSha256,
    chainId: net.chainId,
    contracts: { nft: contracts.nft, landDeed: contracts.landDeed, snapshotNft: contracts.snapshotNft },
    mintedSculptures: prevState?.mintedSculptures || {},
    awakenedParcels: prevState?.awakenedParcels || {},
    mintedLandDeeds: prevState?.mintedLandDeeds || {},
    mintedCameraSnapshots: prevState?.mintedCameraSnapshots || {}
  };

  const eligibleParcels = (snapshot.parcels || []).filter((p) => p.includedForGenesis);
  const sculpturePlan = eligibleParcels.flatMap((p) =>
    (p.sculptures || []).filter((s) => s.includedForGenesis !== false).map((s) => ({ parcel: p, sculpture: s }))
  );
  const awakenPlan = eligibleParcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.PERMANENT_IRL);
  const deedPlan = (snapshot.landDeeds || []).filter((d) => d.includedForGenesis);
  const snapshotNftPlan = (snapshot.cameraSnapshots || []).filter((c) => c.includedForGenesis);

  console.log(`[replay] Verified snapshot (${snapshot.schemaVersion}) SHA-256=${snapshot.manifestSha256}`);
  if (snapshot.merkleRoot) {
    console.log(`[replay] Merkle root:         ${snapshot.merkleRoot} (${snapshot.merkleLeafCount} leaves)`);
  }
  console.log(`[replay] Target network:      ${net.name} (chainId ${net.chainId})`);
  console.log(`[replay] GraffilandNFT:       ${contracts.nft || '(not yet set)'}`);
  console.log(`[replay] GraffilandLandDeed:  ${contracts.landDeed || '(not yet set)'}`);
  console.log(`[replay] GraffilandSnapshot:  ${contracts.snapshotNft || '(not yet set)'}`);
  console.log(
    `[replay] Plan: ${sculpturePlan.length} sculptures, ${awakenPlan.length} land awakenings, ${deedPlan.length} land deeds, ${snapshotNftPlan.length} camera snapshots`
  );
  console.log(
    `[replay] Already recorded: ${Object.keys(state.mintedSculptures).length} sculptures, ${Object.keys(state.awakenedParcels).length} awakenings, ${Object.keys(state.mintedLandDeeds).length} deeds, ${Object.keys(state.mintedCameraSnapshots).length} snapshots`
  );

  if (!args.execute) {
    try {
      const provider = new ethers.JsonRpcProvider(rpcUrl, net.chainId);
      const feeData = await provider.getFeeData();
      const gasPriceWei = feeData.maxFeePerGas || feeData.gasPrice || ethers.parseUnits('0.1', 'gwei');
      const replayGas = BigInt(
        sculpturePlan.length * 260_000 +
          awakenPlan.length * 140_000 +
          deedPlan.length * 250_000 +
          snapshotNftPlan.length * 230_000
      );
      const estWei = (replayGas * gasPriceWei * 135n) / 100n;
      console.log(
        `[replay] Live fee check: gasPrice=${ethers.formatUnits(gasPriceWei, 'gwei')} gwei, est. replay cost (1.35x buffer)=${ethers.formatEther(estWei)} ETH`
      );
    } catch {
      console.log('[replay] Live fee check skipped (RPC unreachable in offline dry-run).');
    }
    console.log('[replay] DRY-RUN complete. No transactions sent.');
    return;
  }

  if (net.key === 'mainnet' && !args.confirmMainnet) {
    throw new Error('Mainnet replay blocked: pass BOTH --execute and --confirm-mainnet-chain-4663.');
  }
  if (!ethers.isAddress(contracts.nft)) {
    throw new Error('Valid GraffilandNFT address (ROBINHOOD_CONTRACT_ADDRESS or manifest) is required.');
  }
  const relayerKey = String(process.env.ROBINHOOD_RELAYER_PRIVATE_KEY || '').trim();
  if (!relayerKey) {
    throw new Error('ROBINHOOD_RELAYER_PRIVATE_KEY is required in environment.');
  }

  const provider = new ethers.JsonRpcProvider(rpcUrl, net.chainId);
  const liveNet = await provider.getNetwork();
  if (Number(liveNet.chainId) !== Number(net.chainId)) {
    throw new Error(`RPC chainId mismatch: expected ${net.chainId}, got ${liveNet.chainId}.`);
  }
  const signer = new ethers.Wallet(relayerKey, provider);
  const balance = await provider.getBalance(signer.address);
  console.log(`[replay] Relayer: ${signer.address} (balance ${ethers.formatEther(balance)} ETH)`);

  const nftContract = new ethers.Contract(contracts.nft, NFT_GENESIS_ABI, signer);
  const deedContract = ethers.isAddress(contracts.landDeed)
    ? new ethers.Contract(contracts.landDeed, LAND_DEED_ABI, signer)
    : null;
  const snapContract = ethers.isAddress(contracts.snapshotNft)
    ? new ethers.Contract(contracts.snapshotNft, SNAPSHOT_NFT_ABI, signer)
    : null;

  // Hydrate idempotency map from live chain events so a lost local state file cannot cause double-mints.
  if (!args.skipChainHydrate) {
    const latestBlock = await provider.getBlockNumber();
    console.log(`[replay] Hydrating prior on-chain events up to block #${latestBlock}...`);
    const mintedLogs = await queryLogsChunked(
      nftContract,
      nftContract.filters.SculptureMinted(),
      contracts.nftDeployBlock,
      latestBlock
    );
    const byKey = new Map();
    for (const log of mintedLogs) {
      const k = `${String(log.args.landParcelId).toLowerCase()}:${String(log.args.proofOfLocationHash).toLowerCase()}:${String(log.args.metadataURI)}`;
      byKey.set(k, log);
    }
    for (const { sculpture } of sculpturePlan) {
      if (state.mintedSculptures[sculpture.sculptureId]) continue;
      const k = `${sculpture.landParcelBytes32.toLowerCase()}:${sculpture.proofHash.toLowerCase()}:${sculpture.metadataUri}`;
      const found = byKey.get(k);
      if (found) {
        state.mintedSculptures[sculpture.sculptureId] = {
          sculptureId: sculpture.sculptureId,
          parcelId: sculpture.parcelId,
          recipientAddress: sculpture.recipientAddress,
          mainnetTokenId: String(found.args.tokenId),
          mainnetTxHash: found.transactionHash,
          mainnetBlockNumber: found.blockNumber,
          testnetChainId: sculpture.testnet?.chainId || 46630,
          testnetContractAddress: sculpture.testnet?.contractAddress || '',
          testnetTokenId: sculpture.testnet?.tokenId || '',
          testnetTxHash: sculpture.testnet?.txHash || '',
          hydratedFromChain: true
        };
      }
    }

    const awakenLogs = await queryLogsChunked(
      nftContract,
      nftContract.filters.LandAwakened(),
      contracts.nftDeployBlock,
      latestBlock
    );
    const awakenedByParcel = new Map(
      awakenLogs.map((l) => [String(l.args.landParcelId).toLowerCase(), l])
    );
    for (const parcel of awakenPlan) {
      if (state.awakenedParcels[parcel.parcelId]) continue;
      const found = awakenedByParcel.get(parcel.landParcelBytes32.toLowerCase());
      if (found) {
        state.awakenedParcels[parcel.parcelId] = {
          parcelId: parcel.parcelId,
          firstHumanArtist: String(found.args.firstHumanArtist),
          mainnetTxHash: found.transactionHash,
          mainnetBlockNumber: found.blockNumber,
          hydratedFromChain: true
        };
      }
    }

    if (deedContract) {
      const deedLogs = await queryLogsChunked(
        deedContract,
        deedContract.filters.LandDeedMinted(),
        contracts.landDeedDeployBlock,
        latestBlock
      );
      const deedByParcel = new Map(
        deedLogs.map((l) => [String(l.args.landParcelId).toLowerCase(), l])
      );
      for (const deed of deedPlan) {
        if (state.mintedLandDeeds[deed.parcelId]) continue;
        const found = deedByParcel.get(deed.landParcelBytes32.toLowerCase());
        if (found) {
          state.mintedLandDeeds[deed.parcelId] = {
            parcelId: deed.parcelId,
            ownerAddress: deed.ownerAddress,
            mainnetContractAddress: contracts.landDeed,
            mainnetTokenId: String(found.args.tokenId),
            mainnetTxHash: found.transactionHash,
            mainnetBlockNumber: found.blockNumber,
            testnetChainId: deed.testnet?.chainId || 46630,
            testnetContractAddress: deed.testnet?.contractAddress || '',
            testnetTokenId: deed.testnet?.tokenId || '',
            testnetTxHash: deed.testnet?.txHash || '',
            hydratedFromChain: true
          };
        }
      }
    }

    if (snapContract) {
      const snapLogs = await queryLogsChunked(
        snapContract,
        snapContract.filters.SnapshotMinted(),
        contracts.snapshotDeployBlock,
        latestBlock
      );
      const snapByKey = new Map(
        snapLogs.map((l) => [
          `${String(l.args.recipient).toLowerCase()}:${String(l.args.landParcelId).toLowerCase()}:${String(l.args.metadataURI)}`,
          l
        ])
      );
      for (const cs of snapshotNftPlan) {
        if (state.mintedCameraSnapshots[cs.snapshotId]) continue;
        const k = `${cs.recipientAddress.toLowerCase()}:${cs.landParcelBytes32.toLowerCase()}:${cs.metadataUri}`;
        const found = snapByKey.get(k);
        if (found) {
          state.mintedCameraSnapshots[cs.snapshotId] = {
            snapshotId: cs.snapshotId,
            parcelId: cs.parcelId,
            recipientAddress: cs.recipientAddress,
            mainnetContractAddress: contracts.snapshotNft,
            mainnetTokenId: String(found.args.tokenId),
            mainnetTxHash: found.transactionHash,
            mainnetBlockNumber: found.blockNumber,
            testnetChainId: cs.testnet?.chainId || 46630,
            testnetContractAddress: cs.testnet?.contractAddress || '',
            testnetTokenId: cs.testnet?.tokenId || '',
            testnetTxHash: cs.testnet?.txHash || '',
            hydratedFromChain: true
          };
        }
      }
    }
    saveJson(args.state, state);
  }

  let sentCount = 0;
  const hitLimit = () => args.limit > 0 && sentCount >= args.limit;

  // 1. Mint eligible sculptures (GLAND)
  for (const { sculpture: s } of sculpturePlan) {
    if (hitLimit()) break;
    if (state.mintedSculptures[s.sculptureId]) continue;
    const receipt = await withRetry(async () => {
      const tx = await nftContract.mintSculpture(
        s.recipientAddress,
        s.metadataUri,
        s.landParcelBytes32,
        s.proofHash,
        s.latE6,
        s.lngE6
      );
      return tx.wait();
    }, `mintSculpture(${s.sculptureId})`);
    let tokenId = '';
    for (const log of receipt.logs || []) {
      try {
        const parsed = nftContract.interface.parseLog(log);
        if (parsed?.name === 'SculptureMinted') {
          tokenId = String(parsed.args.tokenId);
          break;
        }
      } catch {
        // skip unrelated logs
      }
    }
    state.mintedSculptures[s.sculptureId] = {
      sculptureId: s.sculptureId,
      parcelId: s.parcelId,
      recipientAddress: s.recipientAddress,
      mainnetTokenId: tokenId,
      mainnetTxHash: receipt.hash,
      mainnetBlockNumber: receipt.blockNumber,
      testnetChainId: s.testnet?.chainId || 46630,
      testnetContractAddress: s.testnet?.contractAddress || '',
      testnetTokenId: s.testnet?.tokenId || '',
      testnetTxHash: s.testnet?.txHash || '',
      mintedAt: new Date().toISOString()
    };
    sentCount += 1;
    saveJson(args.state, state);
    console.log(`[GLAND] ${s.sculptureId} -> token #${tokenId} (${receipt.hash})`);
  }

  // 2. Activate permanent IRL lands via activateLandByHuman
  for (const p of awakenPlan) {
    if (hitLimit()) break;
    if (state.awakenedParcels[p.parcelId]) continue;
    const firstHuman = p.firstSpark?.address || p.ownerWalletAddress;
    const proofHash = p.sculptures?.[0]?.proofHash || ethers.ZeroHash;
    if (!ethers.isAddress(firstHuman) || proofHash === ethers.ZeroHash) {
      console.warn(`[AWAKEN] Skipping ${p.parcelId}: missing firstHuman or non-zero proofHash.`);
      continue;
    }
    const receipt = await withRetry(async () => {
      const tx = await nftContract.activateLandByHuman(p.landParcelBytes32, firstHuman, proofHash);
      return tx.wait();
    }, `activateLandByHuman(${p.parcelId})`);
    state.awakenedParcels[p.parcelId] = {
      parcelId: p.parcelId,
      firstHumanArtist: firstHuman,
      mainnetTxHash: receipt.hash,
      mainnetBlockNumber: receipt.blockNumber,
      awakenedAt: new Date().toISOString()
    };
    sentCount += 1;
    saveJson(args.state, state);
    console.log(`[AWAKEN] ${p.parcelId} (${firstHuman}) -> ${receipt.hash}`);
  }

  // 3. Mint eligible Land Deeds (SLAND)
  if (deedContract) {
    for (const d of deedPlan) {
      if (hitLimit()) break;
      if (state.mintedLandDeeds[d.parcelId]) continue;
      const receipt = await withRetry(async () => {
        const tx =
          d.firstSparkAddress && ethers.isAddress(d.firstSparkAddress)
            ? await deedContract.mintAwakenedLandDeed(
                d.ownerAddress,
                d.firstSparkAddress,
                d.landParcelBytes32,
                d.metadataUri,
                d.proofHash,
                d.latE6,
                d.lngE6
              )
            : await deedContract.mintLandDeed(
                d.ownerAddress,
                d.landParcelBytes32,
                d.metadataUri,
                d.proofHash,
                d.latE6,
                d.lngE6
              );
        return tx.wait();
      }, `mintLandDeed(${d.parcelId})`);
      let tokenId = '';
      for (const log of receipt.logs || []) {
        try {
          const parsed = deedContract.interface.parseLog(log);
          if (parsed?.name === 'LandDeedMinted') {
            tokenId = String(parsed.args.tokenId);
            break;
          }
        } catch {
          // ignore
        }
      }
      state.mintedLandDeeds[d.parcelId] = {
        parcelId: d.parcelId,
        ownerAddress: d.ownerAddress,
        mainnetContractAddress: contracts.landDeed,
        mainnetTokenId: tokenId,
        mainnetTxHash: receipt.hash,
        mainnetBlockNumber: receipt.blockNumber,
        testnetChainId: d.testnet?.chainId || 46630,
        testnetContractAddress: d.testnet?.contractAddress || '',
        testnetTokenId: d.testnet?.tokenId || '',
        testnetTxHash: d.testnet?.txHash || '',
        mintedAt: new Date().toISOString()
      };
      sentCount += 1;
      saveJson(args.state, state);
      console.log(`[SLAND] ${d.parcelId} -> deed #${tokenId} (${receipt.hash})`);
    }
  } else if (deedPlan.length > 0) {
    console.warn(`[replay] Skipped ${deedPlan.length} Land Deed(s): ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS not set.`);
  }

  // 4. Mint eligible Camera Snapshots (SSNAP)
  if (snapContract) {
    for (const c of snapshotNftPlan) {
      if (hitLimit()) break;
      if (state.mintedCameraSnapshots[c.snapshotId]) continue;
      const receipt = await withRetry(async () => {
        const tx = await snapContract.mintSnapshot(
          c.recipientAddress,
          c.metadataUri,
          c.landParcelBytes32,
          c.sculptureIdHash,
          c.latE6,
          c.lngE6
        );
        return tx.wait();
      }, `mintSnapshot(${c.snapshotId})`);
      let tokenId = '';
      for (const log of receipt.logs || []) {
        try {
          const parsed = snapContract.interface.parseLog(log);
          if (parsed?.name === 'SnapshotMinted') {
            tokenId = String(parsed.args.tokenId);
            break;
          }
        } catch {
          // ignore
        }
      }
      state.mintedCameraSnapshots[c.snapshotId] = {
        snapshotId: c.snapshotId,
        parcelId: c.parcelId,
        recipientAddress: c.recipientAddress,
        mainnetContractAddress: contracts.snapshotNft,
        mainnetTokenId: tokenId,
        mainnetTxHash: receipt.hash,
        mainnetBlockNumber: receipt.blockNumber,
        testnetChainId: c.testnet?.chainId || 46630,
        testnetContractAddress: c.testnet?.contractAddress || '',
        testnetTokenId: c.testnet?.tokenId || '',
        testnetTxHash: c.testnet?.txHash || '',
        mintedAt: new Date().toISOString()
      };
      sentCount += 1;
      saveJson(args.state, state);
      console.log(`[SSNAP] ${c.snapshotId} -> snapshot #${tokenId} (${receipt.hash})`);
    }
  } else if (snapshotNftPlan.length > 0) {
    console.warn(`[replay] Skipped ${snapshotNftPlan.length} Camera Snapshot(s): ROBINHOOD_SNAPSHOT_CONTRACT_ADDRESS not set.`);
  }

  writeOutputs(args, net, snapshot, contracts, state);
  console.log(`[replay] Complete! Sent ${sentCount} tx(s) this run.`);
  console.log(`[replay] Receipts:     ${args.receiptsOut}`);
  console.log(`[replay] Remap SQL:    ${args.sqlOut}`);
  console.log(`[replay] Rollback SQL: ${args.rollbackSqlOut}`);
}

main().catch((err) => {
  console.error('[replay] Failed:', err?.message || err);
  process.exit(1);
});
