/**
 * Zero-PII public backend service for https://snapshot.spray.land (`/api/public/snapshot`).
 * Runs identically on Cloudflare Workers (D1) and Node (SQLite).
 */
import { ROBINHOOD_NETWORKS, TRANSACTION_FEES } from './constants.mjs';
import { abbreviateEthAddress, formatMarkdownChainLink, isEvmAddress } from './ethAddress.mjs';
import {
  CONTRACT_DEPLOYMENT_ORDER,
  ELIGIBILITY_TIERS,
  classifyParcelForMainnet,
  evaluateMainnetReadiness,
  isTierIncludedInMode,
  normalizeWalletAddress,
  sanitizePublicHandle
} from './mainnetSnapshot.mjs';

export const SNAPSHOT_PORTAL_SCHEMA_VERSION = 'sprayland.snapshot-portal.v1';
export const SNAPSHOT_REPO_URL = 'https://github.com/maximusmaximus/sprayland-snapshot';
export const SNAPSHOT_REPO_PAGES_URL = 'https://maximusmaximus.github.io/sprayland-snapshot/';

const PLACEHOLDER_CONTRACT_RE = /^0x0{20,}/i;

function isRealAddress(addr) {
  const clean = String(addr || '').trim();
  return isEvmAddress(clean) && !PLACEHOLDER_CONTRACT_RE.test(clean);
}

/**
 * Returns true when `MAINNET_CUTOVER_FREEZE` is enabled in Worker / Node env.
 */
export function isMainnetCutoverFreezeEnabled(env) {
  return String(env?.MAINNET_CUTOVER_FREEZE || '').trim().toLowerCase() === 'true';
}

export function getMainnetCutoverFreezeMessage(env) {
  return (
    String(env?.MAINNET_CUTOVER_MESSAGE || '').trim() ||
    'SPRAY.LAND is capturing the frozen Robinhood Chain Mainnet genesis snapshot. Browsing and AR stay online; minting, transfers, and marketplace trades will resume shortly.'
  );
}

const FROZEN_WRITE_PATTERNS = [
  /^\/api\/sculptures\/?$/i,
  /^\/api\/sculptures\/publish\/?$/i,
  /^\/api\/sculptures\/[^/]+\/transfer\/?$/i,
  /^\/api\/sculptures\/[^/]+\/revisions/i,
  /^\/api\/sculptures\/[^/]+\/list\/?$/i,
  /^\/api\/sculptures\/[^/]+\/buy\/?$/i,
  /^\/api\/lands\/[^/]+\/deed\/(mint|transfer)/i,
  /^\/api\/lands\/[^/]+\/claim/i,
  /^\/api\/lands\/[^/]+\/list/i,
  /^\/api\/lands\/[^/]+\/buy/i,
  /^\/api\/marketplace\//i,
  /^\/api\/snapshots\/?$/i,
  /^\/api\/snapshots\/[^/]+\/mint/i
];

/**
 * Gates only on-chain / asset-mutating writes during the short cutover snapshot freeze window.
 */
export function isChainMutatingRoute(method, pathname) {
  const m = String(method || 'GET').toUpperCase();
  if (m === 'GET' || m === 'HEAD' || m === 'OPTIONS') return false;
  const p = String(pathname || '');
  return FROZEN_WRITE_PATTERNS.some((re) => re.test(p));
}

async function safeAll(db, sql, params = []) {
  if (!db?.all) return [];
  try {
    const rows = await db.all(sql, params);
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

async function safeGet(db, sql, params = []) {
  if (!db?.get) return null;
  try {
    return (await db.get(sql, params)) || null;
  } catch {
    return null;
  }
}

async function safeCount(db, sql, params = []) {
  const row = await safeGet(db, sql, params);
  if (!row) return 0;
  const val = row.cnt ?? row.count ?? Object.values(row)[0] ?? 0;
  return Number(val) || 0;
}

/**
 * Lightweight timeout-bounded JSON-RPC poll for latest block height & gas price.
 */
export async function probeChainRpcHead(rpcUrl, timeoutMs = 2600) {
  const cleanUrl = String(rpcUrl || '').trim();
  if (!cleanUrl) {
    return { reachable: false, blockNumber: null, gasPriceGwei: null, latencyMs: null };
  }
  const started = Date.now();
  const controller = typeof AbortController !== 'undefined' ? new AbortController() : null;
  const timer = controller ? setTimeout(() => controller.abort(), timeoutMs) : null;
  try {
    const res = await fetch(cleanUrl, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify([
        { jsonrpc: '2.0', id: 1, method: 'eth_blockNumber', params: [] },
        { jsonrpc: '2.0', id: 2, method: 'eth_gasPrice', params: [] }
      ]),
      signal: controller?.signal
    });
    if (!res.ok) {
      return { reachable: false, blockNumber: null, gasPriceGwei: null, latencyMs: Date.now() - started };
    }
    const payload = await res.json();
    const list = Array.isArray(payload) ? payload : [payload];
    const blockHex = list.find((r) => r?.id === 1)?.result;
    const gasHex = list.find((r) => r?.id === 2)?.result;
    const blockNumber = typeof blockHex === 'string' && blockHex.startsWith('0x') ? parseInt(blockHex, 16) : null;
    const gasWei = typeof gasHex === 'string' && gasHex.startsWith('0x') ? BigInt(gasHex) : null;
    const gasPriceGwei = gasWei != null ? Number((Number(gasWei) / 1e9).toFixed(4)) : null;
    return {
      reachable: Number.isFinite(blockNumber),
      blockNumber: Number.isFinite(blockNumber) ? blockNumber : null,
      gasPriceGwei,
      latencyMs: Date.now() - started
    };
  } catch {
    return { reachable: false, blockNumber: null, gasPriceGwei: null, latencyMs: Date.now() - started };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

function mergeContractsForNetwork(networkKey, manifest, activeNetKey, env) {
  const net = ROBINHOOD_NETWORKS[networkKey];
  const explorerBase = net.explorerUrl.replace(/\/+$/, '');
  return CONTRACT_DEPLOYMENT_ORDER.map((spec) => {
    const fromManifest = manifest?.contracts?.[spec.key] || {};
    const fromEnv = activeNetKey === networkKey ? String(env?.[spec.envVar] || '').trim() : '';
    const candidate = isRealAddress(fromManifest.address)
      ? normalizeWalletAddress(fromManifest.address)
      : isRealAddress(fromEnv)
        ? normalizeWalletAddress(fromEnv)
        : '';
    const deployTxHash = String(fromManifest.deployTxHash || '').trim();
    const deployed = Boolean(candidate);
    return {
      order: spec.order,
      key: spec.key,
      contractName: spec.contractName,
      symbol: spec.symbol,
      envVar: spec.envVar,
      purpose: spec.purpose,
      constructorSig: spec.constructorSig,
      chainId: net.chainId,
      address: candidate,
      addressExplorerUrl: deployed ? `${explorerBase}/address/${candidate}` : '',
      deployTxHash,
      deployTxExplorerUrl: deployTxHash ? `${explorerBase}/tx/${deployTxHash}` : '',
      deployBlockNumber: fromManifest.deployBlockNumber ?? null,
      verified: Boolean(fromManifest.verified),
      status: deployed ? (fromManifest.verified ? 'verified' : 'deployed') : 'pending'
    };
  });
}

function isoDaysAgo(nowMs, days) {
  return new Date(nowMs - days * 24 * 60 * 60 * 1000).toISOString();
}

function isoWeekKey(iso) {
  const ts = Date.parse(String(iso || ''));
  if (!Number.isFinite(ts)) return '';
  const d = new Date(ts);
  const utc = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));
  const day = utc.getUTCDay() || 7;
  utc.setUTCDate(utc.getUTCDate() + 4 - day);
  const yearStart = new Date(Date.UTC(utc.getUTCFullYear(), 0, 1));
  const weekNo = Math.ceil(((utc.getTime() - yearStart.getTime()) / 86400000 + 1) / 7);
  return `${utc.getUTCFullYear()}-W${String(weekNo).padStart(2, '0')}`;
}

export async function buildPublicSnapshotPortalData(
  db,
  {
    env = {},
    query = '',
    tier = 'built',
    includeRpc = true,
    mainnetManifest = null,
    testnetManifest = null,
    nowMs = Date.now()
  } = {}
) {
  const activeNetKey =
    String(env?.ROBINHOOD_NETWORK || 'testnet').trim().toLowerCase() === 'mainnet'
      ? 'mainnet'
      : 'testnet';
  const freezeActive = isMainnetCutoverFreezeEnabled(env);
  const normalizedTier = ['permanent', 'built', 'all-active'].includes(String(tier || '').toLowerCase())
    ? String(tier).toLowerCase()
    : 'built';

  const testnetContracts = mergeContractsForNetwork('testnet', testnetManifest, activeNetKey, env);
  const mainnetContracts = mergeContractsForNetwork('mainnet', mainnetManifest, activeNetKey, env);
  const mainnetHasAnyContract = mainnetContracts.some((c) => Boolean(c.address));

  let phase = 'pre_snapshot';
  if (activeNetKey === 'mainnet') phase = 'mainnet_live';
  else if (freezeActive) phase = 'freeze_window';
  else if (mainnetHasAnyContract) phase = 'replay_in_progress';

  const phaseMeta = {
    pre_snapshot: {
      id: 'pre_snapshot',
      label: 'Pre-Snapshot · Testnet Active',
      tone: 'testnet',
      description:
        'SPRAY.LAND is currently live on Robinhood Chain Testnet (46630). Built lands (Permanent IRL + any land with art) and eligible pre-chain artworks with IPFS metadata are tracked below for Mainnet genesis.'
    },
    freeze_window: {
      id: 'freeze_window',
      label: 'Snapshot Freeze In Progress',
      tone: 'warning',
      description: getMainnetCutoverFreezeMessage(env)
    },
    replay_in_progress: {
      id: 'replay_in_progress',
      label: 'Mainnet Contracts Deployed · Replaying Genesis',
      tone: 'info',
      description:
        'Smart contracts are deployed on Robinhood Chain Mainnet (4663) and eligible assets from the frozen testnet snapshot are being minted idempotently.'
    },
    mainnet_live: {
      id: 'mainnet_live',
      label: 'Mainnet Live · Robinhood Chain (4663)',
      tone: 'mainnet',
      description:
        'SPRAY.LAND is live on Robinhood Chain Mainnet (4663). Below are live on-chain blockchain stats, platform usage metrics, and the frozen Testnet Genesis comparison.'
    }
  }[phase];

  const testnetRpcUrl = String(env?.ROBINHOOD_TESTNET_RPC || ROBINHOOD_NETWORKS.testnet.rpcUrl);
  const mainnetRpcUrl = String(env?.ROBINHOOD_MAINNET_RPC || ROBINHOOD_NETWORKS.mainnet.rpcUrl);

  const [
    testnetRpc,
    mainnetRpc,
    usersRows,
    parcelRows,
    stewardRows,
    curationRows,
    sculptureRows,
    modelRows,
    deedRows,
    snapshotRows,
    receiptRows,
    verifiedAgentsCount,
    openMarketCount,
    openLandMarketCount,
    transfersCount,
    mainnetTransfersCount,
    volumeRow,
    viewsRow,
    daoCount,
    treasuryLedgerCount,
    triggersCount,
    linksCount,
    activitiesCount
  ] = await Promise.all([
    includeRpc ? probeChainRpcHead(testnetRpcUrl) : Promise.resolve({ reachable: false, blockNumber: null, gasPriceGwei: null, latencyMs: null }),
    includeRpc ? probeChainRpcHead(mainnetRpcUrl) : Promise.resolve({ reachable: false, blockNumber: null, gasPriceGwei: null, latencyMs: null }),
    safeAll(db, 'SELECT id, username, profile_public, wallet_address, custom_payout_address, created_at FROM users'),
    safeAll(db, 'SELECT parcel_id, geohash, first_claimant_sub, first_claimant_address, updated_at FROM land_parcels'),
    safeAll(
      db,
      'SELECT parcel_id, steward_sub, steward_address, steward_type, status, claimed_at, awakened_at, inactivity_expires_at, lease_expires_at, had_human_interaction, first_human_sub, first_human_address FROM land_steward_state'
    ),
    safeAll(db, 'SELECT parcel_id, custom_name FROM parcel_curations'),
    safeAll(
      db,
      'SELECT id, parcel_id, title, creator_sub, recipient_address, voxel_count, ipfs_metadata_cid, chain_id, contract_address, token_id, tx_hash, simulated_chain, created_at FROM sculptures WHERE hidden = 0'
    ),
    safeAll(db, 'SELECT sculpture_id, model_url FROM sculpture_models'),
    safeAll(
      db,
      'SELECT parcel_id, token_id, contract_address, chain_id, owner_address, tx_hash, simulated FROM land_deed_nfts'
    ),
    safeAll(
      db,
      'SELECT id, user_sub, parcel_id, ipfs_metadata_cid, chain_id, contract_address, token_id, tx_hash, simulated_chain FROM camera_snapshots WHERE deleted = 0'
    ),
    safeAll(
      db,
      'SELECT asset_type, asset_id, parcel_id, recipient_address, testnet_chain_id, testnet_contract_address, testnet_token_id, testnet_tx_hash, mainnet_chain_id, mainnet_contract_address, mainnet_token_id, mainnet_tx_hash, mainnet_block_number, snapshot_tag, migrated_at FROM mainnet_genesis_receipts'
    ),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM agent_accounts WHERE status = 'active'"),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM marketplace_listings WHERE status IN ('active', 'open')"),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM land_marketplace_listings WHERE status IN ('active', 'open')"),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM sculpture_transfers'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM sculpture_transfers WHERE chain_id = 4663'),
    safeGet(
      db,
      'SELECT COALESCE(SUM(total_tx_volume_eth), 0) AS vol, COALESCE(SUM(platform_fees_eth), 0) AS fees FROM land_steward_state'
    ),
    safeGet(
      db,
      'SELECT COALESCE(SUM(page_views), 0) AS page_views, COALESCE(SUM(in_person_views), 0) AS irl_views FROM land_view_stats'
    ),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM land_daos WHERE status = 'active'"),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM land_dao_treasury_ledger'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM land_triggers WHERE enabled = 1'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM entity_links'),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM land_activities WHERE status = 'active'")
  ]);

  const userById = new Map();
  let publicProfiles = 0;
  let users7d = 0;
  const iso7d = isoDaysAgo(nowMs, 7);
  const iso30d = isoDaysAgo(nowMs, 30);
  for (const u of usersRows) {
    const isPublic = u.profile_public === undefined ? true : Number(u.profile_public) !== 0;
    if (isPublic) publicProfiles += 1;
    if (String(u.created_at || '') >= iso7d) users7d += 1;
    const rawHandle = u.username ? `@${String(u.username).trim().replace(/^@+/, '')}` : '';
    const walletAddress = normalizeWalletAddress(u.custom_payout_address || u.wallet_address);
    userById.set(String(u.id), {
      isPublic,
      handle: sanitizePublicHandle(rawHandle, { isPublic }),
      walletAddress,
      embeddedWallet: normalizeWalletAddress(u.wallet_address)
    });
  }

  const stewardByParcel = new Map(stewardRows.map((r) => [String(r.parcel_id || '').toUpperCase(), r]));
  const curationByParcel = new Map(curationRows.map((r) => [String(r.parcel_id || '').toUpperCase(), r]));
  const modelBySculpture = new Map(modelRows.map((r) => [String(r.sculpture_id || ''), r]));

  const sculpturesByParcel = new Map();
  let totalVoxels = 0;
  let customGlbCount = 0;
  let catalogGlbCount = 0;
  let voxelSculpturesCount = 0;
  let testnetOnChainSculptures = 0;
  let preChainSculptures = 0;
  let preChainWithIpfs = 0;
  let mainnetSculpturesTotal = 0;
  let sculptures7d = 0;
  let sculptures30d = 0;
  const weeklyMap = new Map();

  const bumpWeek = (iso, key) => {
    const wk = isoWeekKey(iso);
    if (!wk) return;
    if (!weeklyMap.has(wk)) weeklyMap.set(wk, { week: wk, lands: 0, artworks: 0 });
    weeklyMap.get(wk)[key] += 1;
  };

  for (const s of sculptureRows) {
    const pid = String(s.parcel_id || '').toUpperCase();
    if (!sculpturesByParcel.has(pid)) sculpturesByParcel.set(pid, []);
    sculpturesByParcel.get(pid).push(s);

    const vx = Number(s.voxel_count || 0);
    totalVoxels += vx;
    const model = modelBySculpture.get(String(s.id));
    if (model) {
      if (String(model.model_url || '').includes('/catalog/')) catalogGlbCount += 1;
      else customGlbCount += 1;
    } else {
      voxelSculpturesCount += 1;
    }

    const chainId = Number(s.chain_id || 46630);
    const simulated = Number(s.simulated_chain || 0) !== 0;
    const hasIpfs = Boolean(String(s.ipfs_metadata_cid || '').trim());
    if (!simulated && chainId === ROBINHOOD_NETWORKS.mainnet.chainId) {
      mainnetSculpturesTotal += 1;
    } else if (!simulated) {
      testnetOnChainSculptures += 1;
    } else {
      preChainSculptures += 1;
      if (hasIpfs) preChainWithIpfs += 1;
    }

    const createdAt = String(s.created_at || '');
    if (createdAt >= iso7d) sculptures7d += 1;
    if (createdAt >= iso30d) sculptures30d += 1;
    bumpWeek(createdAt, 'artworks');
  }

  const tierCounts = {
    permanent_irl: 0,
    built_active: 0,
    empty_unbuilt: 0,
    excluded: 0
  };
  let agentStewardLands = 0;
  let lands7d = 0;
  const classifiedParcels = [];

  for (const lp of parcelRows) {
    const pid = String(lp.parcel_id || '').toUpperCase();
    if (!pid) continue;
    const st = stewardByParcel.get(pid);
    const cur = curationByParcel.get(pid);
    const scList = sculpturesByParcel.get(pid) || [];
    const ownerUser = userById.get(String(st?.steward_sub || lp.first_claimant_sub || '')) || null;
    const ownerWallet = normalizeWalletAddress(
      st?.steward_address || ownerUser?.walletAddress || lp.first_claimant_address || ''
    );
    const stewardType = String(st?.steward_type || 'human');
    if (stewardType === 'agent') agentStewardLands += 1;
    const claimedAt = String(st?.claimed_at || lp.updated_at || '');
    if (claimedAt >= iso7d) lands7d += 1;
    bumpWeek(claimedAt, 'lands');

    const cls = classifyParcelForMainnet(
      {
        stewardStatus: st?.status || 'awakened',
        hadHumanInteraction: Number(st?.had_human_interaction || 0) !== 0,
        inactivityExpiresAt: st?.inactivity_expires_at || '',
        leaseExpiresAt: st?.lease_expires_at || ''
      },
      scList,
      { nowMs }
    );
    tierCounts[cls.tier] += 1;
    classifiedParcels.push({
      parcelId: pid,
      geohash: String(lp.geohash || ''),
      customName: String(cur?.custom_name || ''),
      ownerHandle: ownerUser?.handle || '',
      ownerWalletAddress: ownerWallet,
      stewardType,
      tier: cls.tier,
      reason: cls.reason,
      sculptureCount: scList.length,
      sculptures: scList
    });
  }

  const tierPreviews = {};
  for (const mode of ['permanent', 'built', 'all-active']) {
    const matched = classifiedParcels.filter((p) => isTierIncludedInMode(p.tier, mode));
    let scOnChain = 0;
    let scPreChainEligible = 0;
    const wallets = new Set();
    for (const p of matched) {
      if (p.ownerWalletAddress) wallets.add(p.ownerWalletAddress.toLowerCase());
      for (const s of p.sculptures) {
        const simulated = Number(s.simulated_chain || 0) !== 0;
        const hasIpfs = Boolean(String(s.ipfs_metadata_cid || '').trim());
        const rec = normalizeWalletAddress(s.recipient_address || p.ownerWalletAddress);
        if (!simulated) {
          scOnChain += 1;
          if (rec) wallets.add(rec.toLowerCase());
        } else if (hasIpfs) {
          scPreChainEligible += 1;
          if (rec) wallets.add(rec.toLowerCase());
        }
      }
    }
    tierPreviews[mode] = {
      mode,
      eligibleParcels: matched.length,
      eligibleSculptures: scOnChain + scPreChainEligible,
      eligibleSculpturesOnChain: scOnChain,
      eligibleSculpturesPreChainWithIpfs: scPreChainEligible,
      uniqueWallets: wallets.size
    };
  }

  const activePreview = tierPreviews[normalizedTier];
  const deedByParcel = new Map(deedRows.map((d) => [String(d.parcel_id || '').toUpperCase(), d]));
  const eligibleDeedsCount = classifiedParcels.filter(
    (p) => isTierIncludedInMode(p.tier, normalizedTier) && deedByParcel.has(p.parcelId)
  ).length;
  const mainnetDeedsTotal = deedRows.filter(
    (d) => Number(d.simulated ?? 1) === 0 && Number(d.chain_id || 0) === ROBINHOOD_NETWORKS.mainnet.chainId
  ).length;
  const eligibleSnapshotsCount = snapshotRows.filter((c) => Boolean(String(c.ipfs_metadata_cid || '').trim())).length;
  const mainnetSnapshotsTotal = snapshotRows.filter(
    (c) => Number(c.simulated_chain ?? 1) === 0 && Number(c.chain_id || 0) === ROBINHOOD_NETWORKS.mainnet.chainId
  ).length;

  const gasEstimate = evaluateMainnetReadiness(
    {
      inclusionMode: normalizedTier,
      parcels: [],
      landDeeds: [],
      cameraSnapshots: [],
      summary: { openMarketplaceListingsCount: openMarketCount, openLandListingsCount: openLandMarketCount }
    },
    { gasPriceGwei: mainnetRpc.gasPriceGwei || 0.1 }
  );
  const deployGasUnits = gasEstimate.metrics.deployGasUnits;
  const replayGasUnits =
    activePreview.eligibleSculptures * 260_000 +
    tierCounts.permanent_irl * 140_000 +
    eligibleDeedsCount * 250_000 +
    eligibleSnapshotsCount * 230_000;
  const gwei = Math.max(0.01, mainnetRpc.gasPriceGwei || 0.1);
  const recommendedRelayerEthBuffer = Math.max(
    0.03,
    Number(((deployGasUnits + replayGasUnits) * gwei * 1e-9 * 1.35).toFixed(6))
  );

  const genesisSculpturesMigrated = receiptRows.filter((r) => r.asset_type === 'sculpture').length;
  const genesisDeedsMigrated = receiptRows.filter((r) => r.asset_type === 'land_deed').length;
  const genesisSnapshotsMigrated = receiptRows.filter((r) => r.asset_type === 'camera_snapshot').length;
  const landAwakeningsAnchored = receiptRows.filter((r) => r.asset_type === 'land_awakening').length;

  // Optional zero-PII wallet address (`0x...`) or parcel ID (`GLAND-...`) lookup
  const cleanQuery = String(query || '').trim();
  let lookup = null;
  if (cleanQuery) {
    const qLower = cleanQuery.toLowerCase();
    const qUpper = cleanQuery.toUpperCase();
    const isWalletQuery = isEvmAddress(cleanQuery);
    const matchedParcels = classifiedParcels
      .filter((p) =>
        isWalletQuery
          ? p.ownerWalletAddress.toLowerCase() === qLower ||
            p.sculptures.some((s) => String(s.recipient_address || '').toLowerCase() === qLower)
          : p.parcelId === qUpper || p.geohash.toUpperCase() === qUpper
      )
      .slice(0, 50)
      .map((p) => {
        const deed = deedByParcel.get(p.parcelId);
        return {
          parcelId: p.parcelId,
          customName: p.customName || p.parcelId,
          ownerHandle: p.ownerHandle,
          ownerWalletAddress: p.ownerWalletAddress,
          tier: p.tier,
          tierReason: p.reason,
          includedInBuilt: isTierIncludedInMode(p.tier, 'built'),
          includedInPermanent: isTierIncludedInMode(p.tier, 'permanent'),
          needsArtBeforeCutoff: p.tier === ELIGIBILITY_TIERS.EMPTY_UNBUILT,
          sculptureCount: p.sculptureCount,
          hasLandDeed: Boolean(deed),
          deedTokenId: deed?.token_id || '',
          deedChainId: deed ? Number(deed.chain_id || 46630) : null,
          deedTxHash: deed && Number(deed.simulated ?? 1) === 0 ? deed.tx_hash : '',
          sculptures: p.sculptures.slice(0, 25).map((s) => {
            const simulated = Number(s.simulated_chain || 0) !== 0;
            const hasIpfs = Boolean(String(s.ipfs_metadata_cid || '').trim());
            return {
              sculptureId: String(s.id),
              title: String(s.title || 'Untitled'),
              recipientAddress: normalizeWalletAddress(s.recipient_address || p.ownerWalletAddress),
              chainId: Number(s.chain_id || 46630),
              tokenId: String(s.token_id || ''),
              txHash: String(s.tx_hash || ''),
              simulated,
              hasIpfsMetadata: hasIpfs,
              eligibleForGenesis:
                isTierIncludedInMode(p.tier, normalizedTier) && (!simulated || hasIpfs)
            };
          })
        };
      });

    const matchedReceipts = receiptRows
      .filter((r) =>
        isWalletQuery
          ? String(r.recipient_address || '').toLowerCase() === qLower
          : String(r.parcel_id || '').toUpperCase() === qUpper ||
            String(r.asset_id || '').toUpperCase() === qUpper
      )
      .slice(0, 100)
      .map((r) => ({
        assetType: r.asset_type,
        assetId: r.asset_id,
        parcelId: r.parcel_id,
        recipientAddress: normalizeWalletAddress(r.recipient_address),
        testnetChainId: Number(r.testnet_chain_id || 46630),
        testnetContractAddress: r.testnet_contract_address || '',
        testnetTokenId: r.testnet_token_id || '',
        testnetTxHash: r.testnet_tx_hash || '',
        mainnetChainId: Number(r.mainnet_chain_id || 4663),
        mainnetContractAddress: r.mainnet_contract_address || '',
        mainnetTokenId: r.mainnet_token_id || '',
        mainnetTxHash: r.mainnet_tx_hash || '',
        mainnetBlockNumber: Number(r.mainnet_block_number || 0),
        snapshotTag: r.snapshot_tag || '',
        migratedAt: r.migrated_at || ''
      }));

    lookup = {
      query: cleanQuery,
      queryType: isWalletQuery ? 'wallet' : 'parcel',
      matchedParcelsCount: matchedParcels.length,
      matchedReceiptsCount: matchedReceipts.length,
      emptyLandsNeedingArt: matchedParcels.filter((p) => p.needsArtBeforeCutoff).length,
      parcels: matchedParcels,
      receipts: matchedReceipts
    };
  }

  const weeklyGrowth = Array.from(weeklyMap.values())
    .sort((a, b) => a.week.localeCompare(b.week))
    .slice(-8);

  const phases = [
    {
      step: 1,
      id: 'prep',
      title: 'Pre-Snapshot Prep & Verification',
      timing: 'T-7d to T-1d',
      status: phase === 'pre_snapshot' ? 'active' : 'done',
      detail: 'Users place art on empty lands, verify EIP-191 custom payout wallets, and operators verify IPFS pins.'
    },
    {
      step: 2,
      id: 'freeze',
      title: 'Soft Freeze, Listings Expiry & D1 Backup',
      timing: 'T-30m',
      status:
        phase === 'pre_snapshot'
          ? 'pending'
          : phase === 'freeze_window'
            ? 'active'
            : 'done',
      detail: 'MAINNET_CUTOVER_FREEZE pauses mints/trades (~15–30 min) while browsing & AR remain online; D1 backup and Testnet tip block are anchored.'
    },
    {
      step: 3,
      id: 'export',
      title: 'Deterministic Snapshot v2 & Merkle Proof',
      timing: 'T-15m',
      status:
        phase === 'pre_snapshot' || phase === 'freeze_window'
          ? 'pending'
          : 'done',
      detail: 'Zero-PII snapshot bundle, SHA-256 checksums, and sorted-pair Merkle root are tagged in sprayland-snapshot.'
    },
    {
      step: 4,
      id: 'deploy',
      title: 'Deploy & Verify 6 Contracts on Robinhood Chain (4663)',
      timing: 'T-12m',
      status: mainnetHasAnyContract ? 'done' : 'pending',
      detail: 'Deploy RoyaltyRouter, GLAND NFT, SLAND LandDeed, SSNAP SnapshotNFT, Marketplace, and LandTreasury; verify on Blockscout.'
    },
    {
      step: 5,
      id: 'replay',
      title: 'Idempotent Genesis Replay & Ownership Handoff',
      timing: 'T-10m',
      status:
        phase === 'mainnet_live'
          ? 'done'
          : phase === 'replay_in_progress'
            ? 'active'
            : 'pending',
      detail: 'Replay sculptures, activateLandByHuman awakenings, Land Deeds, and Camera Snapshots with chain-event deduplication.'
    },
    {
      step: 6,
      id: 'cutover',
      title: 'D1 Remap, Mainnet Cutover & User Notifications',
      timing: 'T-0',
      status: phase === 'mainnet_live' ? 'done' : 'pending',
      detail: 'Remap pointers while keeping testnet provenance intact, flip live traffic to chain 4663, and deliver personalized migration receipts.'
    }
  ];

  const latestTag =
    String(env?.MAINNET_SNAPSHOT_TAG || mainnetManifest?.snapshotTag || receiptRows[0]?.snapshot_tag || '').trim() ||
    'v0.1.0-testnet-preview';

  return {
    schemaVersion: SNAPSHOT_PORTAL_SCHEMA_VERSION,
    generatedAt: new Date(nowMs).toISOString(),
    zeroPiiVerified: true,
    activeNetwork: activeNetKey,
    phase: phaseMeta,
    freezeActive,
    freezeMessage: freezeActive ? getMainnetCutoverFreezeMessage(env) : '',
    targetSnapshotAt: String(env?.MAINNET_SNAPSHOT_TARGET_AT || '').trim(),
    snapshotRepo: {
      url: SNAPSHOT_REPO_URL,
      pagesUrl: SNAPSHOT_REPO_PAGES_URL,
      latestTag,
      manifestSha256: String(
        env?.MAINNET_SNAPSHOT_SHA256 || mainnetManifest?.previewManifestSha256 || ''
      ).trim(),
      merkleRoot: String(
        env?.MAINNET_SNAPSHOT_MERKLE_ROOT || mainnetManifest?.previewMerkleRoot || ''
      ).trim(),
      anchorBlockNumber:
        Number(env?.MAINNET_SNAPSHOT_ANCHOR_BLOCK || mainnetManifest?.previewAnchorBlockNumber || 0) ||
        null,
      defaultInclusionMode: 'built',
      includeSimulatedWithIpfs: true
    },
    feePolicy: {
      totalBps: TRANSACTION_FEES.totalBps,
      platformBps: TRANSACTION_FEES.platformBps,
      agentStewardBps: TRANSACTION_FEES.agentStewardBps,
      awakenedAgentStewardBps: TRANSACTION_FEES.awakenedAgentStewardBps,
      firstSparkAwakenerBps: TRANSACTION_FEES.firstSparkAwakenerBps,
      humanContributorBps: TRANSACTION_FEES.humanContributorBps
    },
    networks: {
      testnet: {
        ...ROBINHOOD_NETWORKS.testnet,
        rpc: testnetRpc
      },
      mainnet: {
        ...ROBINHOOD_NETWORKS.mainnet,
        wsUrl: 'wss://feed.mainnet.chain.robinhood.com',
        altExplorerUrl: 'https://robin.etherscan.io',
        rpc: mainnetRpc
      }
    },
    selectedTier: normalizedTier,
    tierPreviews,
    testnet: {
      totalParcels: classifiedParcels.length,
      tierCounts,
      agentStewardLands,
      activeSculptures: sculptureRows.length,
      onChainSculptures: testnetOnChainSculptures,
      preChainSculptures,
      preChainSculpturesWithIpfs: preChainWithIpfs,
      artworkBreakdown: {
        customGlb: customGlbCount,
        catalogGlb: catalogGlbCount,
        voxel: voxelSculpturesCount,
        totalVoxels
      },
      landDeeds: deedRows.length,
      eligibleLandDeeds: eligibleDeedsCount,
      cameraSnapshots: snapshotRows.length,
      eligibleCameraSnapshots: eligibleSnapshotsCount,
      openMarketplaceListings: openMarketCount,
      openLandListings: openLandMarketCount,
      totalReplayTransactions:
        activePreview.eligibleSculptures +
        tierCounts.permanent_irl +
        eligibleDeedsCount +
        eligibleSnapshotsCount,
      estimatedGasUnits: deployGasUnits + replayGasUnits,
      recommendedRelayerEthBuffer,
      uniqueEligibleWallets: activePreview.uniqueWallets
    },
    mainnet: {
      live: activeNetKey === 'mainnet',
      genesisAt: String(env?.MAINNET_GENESIS_AT || mainnetManifest?.genesisAt || '').trim(),
      genesisBlockNumber:
        Number(env?.MAINNET_GENESIS_BLOCK || mainnetManifest?.genesisBlockNumber || 0) || null,
      latestBlockNumber: mainnetRpc.blockNumber,
      gasPriceGwei: mainnetRpc.gasPriceGwei,
      contractsDeployed: mainnetContracts.filter((c) => Boolean(c.address)).length,
      contractsVerified: mainnetContracts.filter((c) => c.verified).length,
      contractsTotal: mainnetContracts.length,
      sculpturesTotal: mainnetSculpturesTotal,
      genesisSculpturesMigrated,
      postGenesisSculpturesMinted: Math.max(0, mainnetSculpturesTotal - genesisSculpturesMigrated),
      landDeedsTotal: mainnetDeedsTotal,
      genesisDeedsMigrated,
      cameraSnapshotsTotal: mainnetSnapshotsTotal,
      genesisSnapshotsMigrated,
      landAwakeningsAnchored,
      totalOnChainTransfers: activeNetKey === 'mainnet' ? mainnetTransfersCount || transfersCount : mainnetTransfersCount,
      marketplaceVolumeEth: Number(Number(volumeRow?.vol || 0).toFixed(6)),
      platformFeesEth: Number(Number(volumeRow?.fees || 0).toFixed(6)),
      activeDaos: daoCount,
      treasuryLedgerEntries: treasuryLedgerCount
    },
    usage: {
      users: usersRows.length,
      publicProfiles,
      verifiedAgents: verifiedAgentsCount,
      totalPageViews: Number(viewsRow?.page_views || 0),
      totalInPersonViews: Number(viewsRow?.irl_views || 0),
      totalTransfersAllChains: transfersCount,
      activeTriggers: triggersCount,
      surfaceLinks: linksCount,
      activeActivities: activitiesCount,
      activeDaos: daoCount,
      deltas: {
        users7d,
        lands7d,
        sculptures7d,
        sculptures30d
      },
      weeklyGrowth
    },
    contracts: {
      testnet: testnetContracts,
      mainnet: mainnetContracts,
      owner: isRealAddress(mainnetManifest?.owner) ? normalizeWalletAddress(mainnetManifest.owner) : '',
      relayer: isRealAddress(mainnetManifest?.relayer) ? normalizeWalletAddress(mainnetManifest.relayer) : ''
    },
    phases,
    lookup
  };
}

/**
 * Renders concise zero-PII Markdown summary for agents requesting `snapshot.spray.land` with `Accept: text/markdown`.
 */
export function renderSnapshotPortalMarkdown(data) {
  const tn = data.testnet;
  const mn = data.mainnet;
  const u = data.usage;
  const lines = [
    '# SPRAY.LAND — Robinhood Chain Mainnet Snapshot Hub',
    '',
    `- **Status:** ${data.phase.label}`,
    `- **Active Network:** ${data.activeNetwork === 'mainnet' ? 'Robinhood Chain (4663)' : 'Robinhood Chain Testnet (46630)'}`,
    `- **Updated:** \`${data.generatedAt}\``,
    `- **Public Verification Repo:** ${data.snapshotRepo.url}`,
    `- **Default Inclusion Policy:** \`${data.snapshotRepo.defaultInclusionMode}\` tier (Permanent IRL + lands with art), pre-chain artworks with valid IPFS included`,
    '',
    '## Testnet Snapshot Baseline (Chain 46630)',
    '',
    `- Total Lands: **${tn.totalParcels}** (Permanent IRL: ${tn.tierCounts.permanent_irl}, Built Active: ${tn.tierCounts.built_active}, Empty Unbuilt: ${tn.tierCounts.empty_unbuilt}, Excluded: ${tn.tierCounts.excluded})`,
    `- Eligible Lands (\`built\`): **${data.tierPreviews.built.eligibleParcels}**`,
    `- Active Sculptures: **${tn.activeSculptures}** (On-chain: ${tn.onChainSculptures}, Pre-chain with IPFS: ${tn.preChainSculpturesWithIpfs})`,
    `- Land Deeds: **${tn.landDeeds}** · Camera Snapshots: **${tn.cameraSnapshots}** · Unique Wallets: **${tn.uniqueEligibleWallets}**`,
    '',
    '## Mainnet Blockchain Stats (Chain 4663)',
    '',
    `- Live: **${mn.live ? 'Yes' : 'Pending cutover'}** · Latest Block: \`${mn.latestBlockNumber ?? 'n/a'}\` · Gas: \`${mn.gasPriceGwei ?? 'n/a'} gwei\``,
    `- Contracts Deployed: **${mn.contractsDeployed}/${mn.contractsTotal}** (Verified: ${mn.contractsVerified})`,
    `- Sculptures (` + '`GLAND`' + `): **${mn.sculpturesTotal}** (Genesis migrated: ${mn.genesisSculpturesMigrated}, Post-genesis: ${mn.postGenesisSculpturesMinted})`,
    `- Land Deeds (` + '`SLAND`' + `): **${mn.landDeedsTotal}** · Camera Snapshots (` + '`SSNAP`' + `): **${mn.cameraSnapshotsTotal}** · Land Awakenings: **${mn.landAwakeningsAnchored}**`,
    '',
    '## Platform Usage',
    '',
    `- Users: **${u.users}** (${u.deltas.users7d} new in 7d) · Verified AI Agents: **${u.verifiedAgents}**`,
    `- Total Views: **${u.totalPageViews}** · Verified IRL Visits: **${u.totalInPersonViews}**`,
    `- Active Triggers: **${u.activeTriggers}** · Surface Links: **${u.surfaceLinks}** · Active Activities: **${u.activeActivities}** · Active DAOs: **${u.activeDaos}**`,
    '',
    '## Mainnet Contract Registry',
    '',
    '| # | Contract | Token | Status | Address | Deploy Tx |',
    '| :-: | :--- | :--- | :--- | :--- | :--- |'
  ];

  for (const c of data.contracts.mainnet) {
    const addrCell = c.address
      ? formatMarkdownChainLink(c.address, { kind: 'address', chainId: 4663 })
      : 'Pending';
    const txCell = c.deployTxHash
      ? formatMarkdownChainLink(c.deployTxHash, { kind: 'tx', chainId: 4663 })
      : '—';
    lines.push(
      `| ${c.order} | ${c.contractName} | ${c.symbol || '—'} | ${c.status} | ${addrCell} | ${txCell} |`
    );
  }
  lines.push(
    '',
    `- Lookup any wallet (\`${abbreviateEthAddress('0x66E681150eEf6AC5AAe1edc9EDc5133eC38e0Fe5')}\`) or parcel: \`https://api.spray.land/api/public/snapshot?q=<address-or-parcel>\``,
    ''
  );
  return lines.join('\n');
}
