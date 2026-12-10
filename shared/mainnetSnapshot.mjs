import { ethers } from 'ethers';
import { ROBINHOOD_NETWORKS, TRANSACTION_FEES } from './constants.mjs';
import { formatMarkdownChainLink } from './ethAddress.mjs';

export const SNAPSHOT_SCHEMA_VERSION = 'sprayland.mainnet-genesis.v2';
export const LEGACY_SNAPSHOT_SCHEMA_VERSION = 'sprayland.mainnet-genesis.v1';

export const ELIGIBILITY_TIERS = {
  PERMANENT_IRL: 'permanent_irl',
  BUILT_ACTIVE: 'built_active',
  EMPTY_UNBUILT: 'empty_unbuilt',
  EXCLUDED: 'excluded'
};

export const CONTRACT_DEPLOYMENT_ORDER = Object.freeze([
  {
    order: 1,
    key: 'royaltyRouter',
    contractName: 'GraffilandRoyaltyRouter',
    symbol: null,
    envVar: 'ROBINHOOD_ROYALTY_ROUTER_ADDRESS',
    deployGasEstimate: 1_900_000,
    constructorSig: '(initialOwner, initialRelayer, initialTreasury)',
    purpose: 'Splits 5% platform, 3% Land Steward (2% agent / 1% First-Spark), and 2% IRL human pool royalties.'
  },
  {
    order: 2,
    key: 'nft',
    contractName: 'GraffilandNFT',
    symbol: 'GLAND',
    envVar: 'ROBINHOOD_CONTRACT_ADDRESS',
    deployGasEstimate: 3_200_000,
    constructorSig: '(initialOwner, initialRelayer, royaltyReceiver)',
    purpose: 'Core ERC-721 3D artwork & Proof-of-Location sculpture NFTs plus human land awakening state.'
  },
  {
    order: 3,
    key: 'landDeed',
    contractName: 'GraffilandLandDeed',
    symbol: 'SLAND',
    envVar: 'ROBINHOOD_LAND_DEED_CONTRACT_ADDRESS',
    deployGasEstimate: 2_800_000,
    constructorSig: '(initialOwner, initialRelayer, royaltyReceiver)',
    purpose: 'Transferable ERC-721 Virtual Land Deed NFTs for permanent / IRL-awakened parcels.'
  },
  {
    order: 4,
    key: 'snapshotNft',
    contractName: 'GraffilandSnapshotNFT',
    symbol: 'SSNAP',
    envVar: 'ROBINHOOD_SNAPSHOT_CONTRACT_ADDRESS',
    deployGasEstimate: 2_500_000,
    constructorSig: '(initialOwner, initialRelayer, royaltyReceiver)',
    purpose: 'ERC-721 Camera Snapshot photo NFTs captured inside AR/VR spaces.'
  },
  {
    order: 5,
    key: 'marketplace',
    contractName: 'GraffilandMarketplace',
    symbol: null,
    envVar: 'ROBINHOOD_MARKETPLACE_ADDRESS',
    deployGasEstimate: 2_700_000,
    constructorSig: '(initialOwner, initialRelayer, nftAddress, routerAddress)',
    purpose: 'On-chain escrow marketplace for GLAND sculptures, SLAND Land Deeds, and quest bounties.'
  },
  {
    order: 6,
    key: 'landTreasury',
    contractName: 'GraffilandLandTreasury',
    symbol: null,
    envVar: 'ROBINHOOD_TREASURY_CONTRACT_ADDRESS',
    deployGasEstimate: 1_900_000,
    constructorSig: '(initialOwner, initialRelayer)',
    purpose: 'EIP-712 quorum-signed shared treasury vault for Land DAOs.'
  }
]);

const BYTES32_HEX_RE = /^0x[a-fA-F0-9]{64}$/;
const EMAIL_LIKE_RE = /\b[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,}\b/i;
const PAIRING_CODE_RE = /\bGLP-[A-Z0-9-]{4,}\b/;

export function stableStringify(value) {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((v) => stableStringify(v)).join(',')}]`;
  }
  const keys = Object.keys(value).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(value[k])}`).join(',')}}`;
}

export async function sha256HexUtf8(text) {
  const bytes = new TextEncoder().encode(String(text || ''));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}

export function normalizeWalletAddress(addr) {
  const raw = String(addr || '').trim();
  if (!raw || !ethers.isAddress(raw)) return '';
  return ethers.getAddress(raw);
}

export function resolveParcelBytes32(parcelId) {
  const clean = String(parcelId || '').trim().toUpperCase();
  return ethers.keccak256(ethers.toUtf8Bytes(clean));
}

export function resolveIdBytes32(id) {
  const clean = String(id || '').trim();
  return ethers.keccak256(ethers.toUtf8Bytes(clean));
}

/**
 * Prevents accidental email leakage or private-profile display name exposure in public snapshots.
 */
export function sanitizePublicHandle(raw, { isPublic = true } = {}) {
  if (!isPublic) return '';
  const clean = String(raw || '').trim();
  if (!clean || EMAIL_LIKE_RE.test(clean) || PAIRING_CODE_RE.test(clean)) return '';
  return clean;
}

function isIsoExpired(iso, nowMs) {
  const clean = String(iso || '').trim();
  if (!clean) return false;
  const ts = Date.parse(clean);
  return Number.isFinite(ts) && ts <= nowMs;
}

/**
 * Classifies a testnet parcel into its mainnet genesis eligibility tier.
 */
export function classifyParcelForMainnet(parcel, visibleSculptures = [], { nowMs = Date.now() } = {}) {
  const status = String(parcel.stewardStatus || 'awakened').toLowerCase();
  if (status === 'archived' || status === 'reclaimed') {
    return {
      tier: ELIGIBILITY_TIERS.EXCLUDED,
      reason: `Parcel status is "${status}"`
    };
  }
  if (isIsoExpired(parcel.leaseExpiresAt, nowMs) || isIsoExpired(parcel.inactivityExpiresAt, nowMs)) {
    return {
      tier: ELIGIBILITY_TIERS.EXCLUDED,
      reason: 'Parcel lease/inactivity timer already expired'
    };
  }

  const artCount = Array.isArray(visibleSculptures) ? visibleSculptures.length : 0;
  const hadIrl = Boolean(parcel.hadHumanInteraction);
  const noExpiry =
    !String(parcel.inactivityExpiresAt || '').trim() && !String(parcel.leaseExpiresAt || '').trim();

  if (artCount > 0 && hadIrl && noExpiry) {
    return {
      tier: ELIGIBILITY_TIERS.PERMANENT_IRL,
      reason: 'Permanent IRL human art-minted parcel (no expiry timer)'
    };
  }

  if (artCount > 0) {
    return {
      tier: ELIGIBILITY_TIERS.BUILT_ACTIVE,
      reason: hadIrl
        ? 'Active parcel with built 3D artwork & verified IRL visit (28d timer active until IRL art)'
        : 'Active parcel with built 3D artwork (eligible in built genesis tier; add IRL AR art for permanent status)'
    };
  }

  return {
    tier: ELIGIBILITY_TIERS.EMPTY_UNBUILT,
    reason:
      'Pre-claimed land with 0 visible artworks — add artwork before snapshot cutoff to include in built genesis mint'
  };
}

/**
 * Checks whether a parcel tier is included under the selected genesis inclusion mode.
 *  - 'permanent'  -> ONLY permanent_irl
 *  - 'built'      -> permanent_irl + built_active (default)
 *  - 'all-active' -> permanent_irl + built_active + empty_unbuilt
 */
export function isTierIncludedInMode(tier, inclusionMode = 'built') {
  const mode = String(inclusionMode || 'built').toLowerCase();
  if (mode === 'permanent') return tier === ELIGIBILITY_TIERS.PERMANENT_IRL;
  if (mode === 'all-active') {
    return (
      tier === ELIGIBILITY_TIERS.PERMANENT_IRL ||
      tier === ELIGIBILITY_TIERS.BUILT_ACTIVE ||
      tier === ELIGIBILITY_TIERS.EMPTY_UNBUILT
    );
  }
  return tier === ELIGIBILITY_TIERS.PERMANENT_IRL || tier === ELIGIBILITY_TIERS.BUILT_ACTIVE;
}

/**
 * Builds canonical Merkle leaf objects sorted deterministically across all eligible genesis assets.
 */
export function collectSnapshotMerkleLeaves(snapshot) {
  const leaves = [];
  for (const p of snapshot?.parcels || []) {
    if (!p.includedForGenesis) continue;
    for (const s of p.sculptures || []) {
      if (s.includedForGenesis === false) continue;
      leaves.push({
        assetType: 'sculpture',
        assetId: String(s.sculptureId),
        parcelId: String(p.parcelId),
        recipientAddress: String(s.recipientAddress || '').toLowerCase(),
        metadataUri: String(s.metadataUri || '')
      });
    }
  }
  for (const d of snapshot?.landDeeds || []) {
    if (!d.includedForGenesis) continue;
    leaves.push({
      assetType: 'land_deed',
      assetId: String(d.parcelId),
      parcelId: String(d.parcelId),
      recipientAddress: String(d.ownerAddress || '').toLowerCase(),
      metadataUri: String(d.metadataUri || '')
    });
  }
  for (const c of snapshot?.cameraSnapshots || []) {
    if (!c.includedForGenesis) continue;
    leaves.push({
      assetType: 'camera_snapshot',
      assetId: String(c.snapshotId),
      parcelId: String(c.parcelId || ''),
      recipientAddress: String(c.recipientAddress || '').toLowerCase(),
      metadataUri: String(c.metadataUri || '')
    });
  }
  leaves.sort((a, b) =>
    `${a.assetType}:${a.parcelId}:${a.assetId}`.localeCompare(`${b.assetType}:${b.parcelId}:${b.assetId}`)
  );
  return leaves;
}

async function hashPairHex(leftHex, rightHex) {
  const [a, b] = leftHex <= rightHex ? [leftHex, rightHex] : [rightHex, leftHex];
  return `0x${await sha256HexUtf8(`node:${a}:${b}`)}`;
}

/**
 * Computes a deterministic sorted-pair SHA-256 Merkle root and optional inclusion proofs.
 */
export async function computeSnapshotMerkleTree(snapshot, { includeProofs = false } = {}) {
  const leaves = collectSnapshotMerkleLeaves(snapshot);
  if (leaves.length === 0) {
    const emptyRoot = `0x${await sha256HexUtf8('sprayland.merkle.empty.v2')}`;
    return { algorithm: 'sha256-sorted-pair', root: emptyRoot, leafCount: 0, leaves: [], proofs: {} };
  }
  const hashedLeaves = [];
  for (const leaf of leaves) {
    const hash = `0x${await sha256HexUtf8(`leaf:${stableStringify(leaf)}`)}`;
    hashedLeaves.push({ ...leaf, key: `${leaf.assetType}:${leaf.assetId}`, hash });
  }

  const levels = [hashedLeaves.map((l) => l.hash)];
  while (levels[levels.length - 1].length > 1) {
    const prev = levels[levels.length - 1];
    const next = [];
    for (let i = 0; i < prev.length; i += 2) {
      const left = prev[i];
      const right = i + 1 < prev.length ? prev[i + 1] : prev[i];
      next.push(await hashPairHex(left, right));
    }
    levels.push(next);
  }
  const root = levels[levels.length - 1][0];

  const proofs = {};
  if (includeProofs) {
    for (let idx = 0; idx < hashedLeaves.length; idx += 1) {
      const proof = [];
      let cursor = idx;
      for (let lvl = 0; lvl < levels.length - 1; lvl += 1) {
        const nodes = levels[lvl];
        const siblingIdx = cursor % 2 === 0 ? cursor + 1 : cursor - 1;
        proof.push(siblingIdx < nodes.length ? nodes[siblingIdx] : nodes[cursor]);
        cursor = Math.floor(cursor / 2);
      }
      proofs[hashedLeaves[idx].key] = {
        leafHash: hashedLeaves[idx].hash,
        leaf: leaves[idx],
        proof
      };
    }
  }

  return {
    algorithm: 'sha256-sorted-pair',
    root,
    leafCount: hashedLeaves.length,
    leaves: hashedLeaves,
    proofs
  };
}

export async function verifyMerkleProof(leaf, proof, expectedRoot) {
  let current =
    typeof leaf === 'string' && leaf.startsWith('0x')
      ? leaf
      : `0x${await sha256HexUtf8(`leaf:${stableStringify(leaf)}`)}`;
  for (const sibling of proof || []) {
    current = await hashPairHex(current, sibling);
  }
  return current.toLowerCase() === String(expectedRoot || '').toLowerCase();
}

/**
 * Builds a deterministic, zero-PII, checksummed & Merkle-anchored Testnet -> Mainnet Genesis Snapshot (v2).
 */
export async function buildMainnetGenesisSnapshot({
  sourceNetwork = 'testnet',
  targetNetwork = 'mainnet',
  inclusionMode = 'built',
  includeSimulatedWithIpfs = true,
  enforceVerifiedPayouts = false,
  sourceAnchor = null,
  gasPriceGwei = 0.1,
  capturedAt = new Date().toISOString(),
  nowMs = Date.now(),
  users = [],
  payoutAddressProofs = null,
  parcels = [],
  stewardStates = [],
  volumes = [],
  curations = [],
  settings = [],
  contributors = [],
  sculptures = [],
  sculptureModels = [],
  sculptureAnchors = [],
  sculptureLayers = [],
  landDeeds = [],
  cameraSnapshots = [],
  openMarketplaceListingsCount = 0,
  openLandListingsCount = 0
}) {
  const verifiedPayoutByUser = new Map();
  const hasProofTable = Array.isArray(payoutAddressProofs);
  if (hasProofTable) {
    for (const pr of payoutAddressProofs) {
      if (!pr?.user_id || !pr?.address) continue;
      const norm = normalizeWalletAddress(pr.address);
      if (norm) verifiedPayoutByUser.set(String(pr.user_id), norm);
    }
  }

  const unverifiedPayoutUsers = [];
  const userById = new Map();
  for (const u of users || []) {
    if (!u?.id) continue;
    const uid = String(u.id);
    const isPublic = u.profile_public === undefined ? true : Number(u.profile_public) !== 0;
    const embeddedWallet = normalizeWalletAddress(u.wallet_address);
    const requestedCustom = normalizeWalletAddress(u.custom_payout_address);
    const provenAddr = verifiedPayoutByUser.get(uid) || '';
    const customVerified = Boolean(requestedCustom && provenAddr && requestedCustom === provenAddr);
    if (requestedCustom && hasProofTable && !customVerified) {
      unverifiedPayoutUsers.push({
        walletAddress: embeddedWallet,
        requestedCustomPayout: requestedCustom
      });
    }
    const useCustom = requestedCustom && (!enforceVerifiedPayouts || !hasProofTable || customVerified);
    const payoutAddress = (useCustom ? requestedCustom : '') || embeddedWallet;
    const rawHandle = u.username ? `@${String(u.username).trim().replace(/^@+/, '')}` : '';
    userById.set(uid, {
      id: uid,
      isPublic,
      handle: sanitizePublicHandle(rawHandle, { isPublic }),
      userNumber: Number(u.user_number || 0),
      walletAddress: embeddedWallet,
      payoutAddress,
      customPayoutVerified: requestedCustom ? (hasProofTable ? customVerified : null) : null,
      createdAt: String(u.created_at || '')
    });
  }

  const stewardByParcel = new Map((stewardStates || []).map((r) => [String(r.parcel_id).toUpperCase(), r]));
  const volumeByParcel = new Map((volumes || []).map((r) => [String(r.parcel_id).toUpperCase(), r]));
  const curationByParcel = new Map((curations || []).map((r) => [String(r.parcel_id).toUpperCase(), r]));
  const settingsByParcel = new Map((settings || []).map((r) => [String(r.parcel_id).toUpperCase(), r]));
  const modelBySculpture = new Map((sculptureModels || []).map((r) => [String(r.sculpture_id), r]));
  const anchorBySculpture = new Map((sculptureAnchors || []).map((r) => [String(r.sculpture_id), r]));
  const layerBySculpture = new Map((sculptureLayers || []).map((r) => [String(r.sculpture_id), r]));

  const contributorsByParcel = new Map();
  for (const c of contributors || []) {
    const pid = String(c.parcel_id || '').toUpperCase();
    if (!pid) continue;
    if (!contributorsByParcel.has(pid)) contributorsByParcel.set(pid, []);
    const u = userById.get(String(c.contributor_sub || ''));
    contributorsByParcel.get(pid).push({
      handle: u?.handle || '',
      walletAddress: normalizeWalletAddress(c.contributor_address || u?.payoutAddress || ''),
      role: String(c.role || (Number(c.can_edit_sculptures ?? 1) ? 'contributor' : 'viewer')),
      addedAt: String(c.created_at || '')
    });
  }

  const sculpturesByParcel = new Map();
  for (const s of sculptures || []) {
    if (Number(s.hidden || 0) !== 0) continue;
    const pid = String(s.parcel_id || '').toUpperCase();
    if (!pid) continue;
    if (!sculpturesByParcel.has(pid)) sculpturesByParcel.set(pid, []);

    const creator = userById.get(String(s.creator_sub || ''));
    const recipientAddress = normalizeWalletAddress(s.recipient_address || creator?.payoutAddress || '');
    const model = modelBySculpture.get(String(s.id));
    const anchor = anchorBySculpture.get(String(s.id));
    const layer = layerBySculpture.get(String(s.id));
    const metadataCid = String(s.ipfs_metadata_cid || '').trim();
    const isSimulated = Number(s.simulated_chain || 0) !== 0;
    const sculptureIncluded = !isSimulated || (includeSimulatedWithIpfs && Boolean(metadataCid));
    const lat = Number(s.lat);
    const lng = Number(s.lng);

    const safeCreatorFallback = sanitizePublicHandle(s.creator_name, {
      isPublic: creator ? creator.isPublic : true
    });
    const safeAgentName = sanitizePublicHandle(layer?.agent_name || s.agent_name || '', {
      isPublic: true
    });

    sculpturesByParcel.get(pid).push({
      sculptureId: String(s.id),
      parcelId: pid,
      landParcelBytes32: resolveParcelBytes32(pid),
      title: String(s.title || ''),
      description: String(s.description || ''),
      artistHandle: creator?.handle || safeCreatorFallback,
      recipientAddress,
      includedForGenesis: sculptureIncluded,
      exclusionReason: sculptureIncluded
        ? ''
        : isSimulated && !includeSimulatedWithIpfs
          ? 'Pre-chain simulated testnet sculpture excluded by policy'
          : 'Pre-chain simulated testnet sculpture missing ipfsMetadataCid',
      lat,
      lng,
      latE6: Number.isFinite(lat) ? Math.round(lat * 1e6) : 0,
      lngE6: Number.isFinite(lng) ? Math.round(lng * 1e6) : 0,
      altitude: s.altitude != null ? Number(s.altitude) : null,
      geohash: String(s.geohash || ''),
      placeName: String(s.place_name || ''),
      country: String(s.country || ''),
      voxelCount: Number(s.voxel_count || 0),
      polScore: Number(s.pol_score || 0),
      proofHash: String(s.proof_hash || ''),
      ipfsMetadataCid: metadataCid,
      ipfsModelCid: String(s.ipfs_model_cid || '').trim(),
      ipfsImageCid: String(s.ipfs_image_cid || '').trim(),
      ipfsGatewayUrl: String(s.ipfs_gateway_url || '').trim(),
      metadataUri: metadataCid ? `ipfs://${metadataCid}` : '',
      previewUrl:
        String(s.preview_data_url || '').startsWith('http') ? String(s.preview_data_url) : '',
      customModel: model
        ? {
            format: String(model.model_format || 'glb'),
            mimeType: String(model.mime_type || 'model/gltf-binary'),
            modelCid: String(model.model_cid || ''),
            modelUrl: String(model.model_url || ''),
            byteLength: Number(model.byte_length || 0),
            scale: Number(model.scale ?? 1),
            rotationY: Number(model.rotation_y ?? 0)
          }
        : null,
      anchorOffset: anchor
        ? {
            dx: Number(anchor.dx ?? 0),
            dy: Number(anchor.dy ?? 0),
            dz: Number(anchor.dz ?? 0),
            yaw: Number(anchor.yaw ?? 0)
          }
        : null,
      layer: layer
        ? {
            layerRole: String(layer.layer_role || 'artist_work'),
            questId: String(layer.quest_id || ''),
            plinthSlotId: String(layer.plinth_slot_id || ''),
            agentName: safeAgentName,
            qualContributor: Number(layer.qual_contributor || 0) !== 0
          }
        : null,
      testnet: {
        chainId: Number(s.chain_id || ROBINHOOD_NETWORKS.testnet.chainId),
        chainName: String(s.chain_name || ROBINHOOD_NETWORKS.testnet.name),
        contractAddress: String(s.contract_address || ''),
        tokenId: String(s.token_id || ''),
        txHash: String(s.tx_hash || ''),
        simulatedChain: isSimulated
      },
      royaltyBps: Number(s.royalty_bps ?? TRANSACTION_FEES.platformBps),
      royaltyReceiver: normalizeWalletAddress(s.royalty_receiver || ''),
      createdAt: String(s.created_at || '')
    });
  }

  for (const list of sculpturesByParcel.values()) {
    list.sort(
      (a, b) => a.createdAt.localeCompare(b.createdAt) || a.sculptureId.localeCompare(b.sculptureId)
    );
  }

  const allParcels = [];
  const parcelMap = new Map();
  const sortedRawParcels = [...(parcels || [])].sort((a, b) =>
    String(a.parcel_id || '').localeCompare(String(b.parcel_id || ''))
  );

  for (const lp of sortedRawParcels) {
    const pid = String(lp.parcel_id || '').toUpperCase();
    if (!pid) continue;
    const st = stewardByParcel.get(pid) || null;
    const vol = volumeByParcel.get(pid) || null;
    const cur = curationByParcel.get(pid) || null;
    const set = settingsByParcel.get(pid) || null;
    const scList = sculpturesByParcel.get(pid) || [];

    const ownerSub = String(st?.steward_sub || cur?.owner_sub || lp.first_claimant_sub || '');
    const ownerUser = userById.get(ownerSub) || null;
    const ownerWallet = normalizeWalletAddress(
      st?.steward_address || ownerUser?.payoutAddress || lp.first_claimant_address || ''
    );
    const firstHumanUser = st?.first_human_sub ? userById.get(String(st.first_human_sub)) : null;
    const firstSparkAddress = normalizeWalletAddress(
      st?.first_human_address || firstHumanUser?.payoutAddress || ''
    );
    const hasDistinctFirstSpark = Boolean(
      firstSparkAddress && ownerWallet && firstSparkAddress.toLowerCase() !== ownerWallet.toLowerCase()
    );
    const centerLat = Number(vol?.center_lat ?? lp.center_lat);
    const centerLng = Number(vol?.center_lng ?? lp.center_lng);

    const baseParcel = {
      parcelId: pid,
      landParcelBytes32: resolveParcelBytes32(pid),
      geohash: String(lp.geohash || ''),
      centerLat,
      centerLng,
      latE6: Number.isFinite(centerLat) ? Math.round(centerLat * 1e6) : 0,
      lngE6: Number.isFinite(centerLng) ? Math.round(centerLng * 1e6) : 0,
      customName: String(cur?.custom_name || ''),
      description: String(cur?.curation_note || ''),
      featuredSculptureId: String(cur?.featured_sculpture_id || ''),
      ownerHandle: ownerUser?.handle || '',
      ownerWalletAddress: ownerWallet,
      stewardType: String(st?.steward_type || 'human'),
      stewardStatus: String(st?.status || 'awakened'),
      hadHumanInteraction: Number(st?.had_human_interaction || 0) !== 0,
      lastHumanInteractionType: String(st?.last_human_interaction_type || ''),
      firstSpark: firstSparkAddress
        ? {
            address: firstSparkAddress,
            handle: firstHumanUser?.handle || '',
            hasDistinctFirstSpark
          }
        : null,
      claimedAt: String(st?.claimed_at || lp.updated_at || ''),
      awakenedAt: String(st?.awakened_at || ''),
      inactivityExpiresAt: String(st?.inactivity_expires_at || ''),
      leaseExpiresAt: String(st?.lease_expires_at || ''),
      volume: vol
        ? {
            widthMeters: Number(vol.width_meters),
            depthMeters: Number(vol.depth_meters),
            heightMeters: Number(vol.height_meters),
            zScale: Number(vol.z_scale ?? 1),
            rotationDeg: Number(vol.rotation_deg ?? 0),
            baseAltitudeM: vol.base_altitude_m != null ? Number(vol.base_altitude_m) : 0,
            anchorAltitudeMslM:
              vol.anchor_altitude_msl_m != null ? Number(vol.anchor_altitude_msl_m) : null,
            altitudeAccuracyM:
              vol.altitude_accuracy_m != null ? Number(vol.altitude_accuracy_m) : null,
            altitudeSource: String(vol.altitude_source || '')
          }
        : null,
      settings: {
        frozen: Boolean(set?.freeze_placements),
        requireApproval: Boolean(set?.require_approval),
        allowContributorEdits: set ? Boolean(set.allow_contributor_edits) : true,
        allowAgentErase: set ? Boolean(set.allow_agent_erase) : true
      },
      contributors: contributorsByParcel.get(pid) || [],
      visibleSculptureCount: scList.length
    };

    const classification = classifyParcelForMainnet(baseParcel, scList, { nowMs });
    const includedForGenesis = isTierIncludedInMode(classification.tier, inclusionMode);

    const finalizedSculptures = scList.map((sc) => ({
      ...sc,
      includedForGenesis: includedForGenesis && sc.includedForGenesis
    }));

    const parcelRecord = {
      ...baseParcel,
      eligibilityTier: classification.tier,
      eligibilityReason: classification.reason,
      includedForGenesis,
      sculptures: finalizedSculptures
    };
    allParcels.push(parcelRecord);
    parcelMap.set(pid, parcelRecord);
  }

  const normalizedLandDeeds = [...(landDeeds || [])]
    .filter((d) => d?.parcel_id)
    .sort((a, b) => String(a.parcel_id).localeCompare(String(b.parcel_id)))
    .map((d) => {
      const pid = String(d.parcel_id).toUpperCase();
      const parcel = parcelMap.get(pid) || null;
      const ownerUser = d.owner_sub ? userById.get(String(d.owner_sub)) : null;
      const ownerAddress = normalizeWalletAddress(
        d.owner_address || ownerUser?.payoutAddress || parcel?.ownerWalletAddress || ''
      );
      const firstSparkAddress = parcel?.firstSpark?.hasDistinctFirstSpark
        ? parcel.firstSpark.address
        : '';
      const firstSculpture = parcel?.sculptures?.[0] || null;
      const proofHash =
        firstSculpture && BYTES32_HEX_RE.test(firstSculpture.proofHash)
          ? firstSculpture.proofHash
          : resolveIdBytes32(`land-deed:${pid}`);
      const includedForGenesis = Boolean(parcel?.includedForGenesis);
      return {
        parcelId: pid,
        landParcelBytes32: resolveParcelBytes32(pid),
        ownerHandle: ownerUser?.handle || parcel?.ownerHandle || '',
        ownerAddress,
        originalStewardAddress: normalizeWalletAddress(d.original_steward_address || ownerAddress),
        firstSparkAddress,
        metadataUri: String(d.metadata_uri || firstSculpture?.metadataUri || ''),
        proofHash,
        latE6: parcel?.latE6 ?? 0,
        lngE6: parcel?.lngE6 ?? 0,
        mintTrigger: String(d.mint_trigger || 'awakened'),
        includedForGenesis,
        testnet: {
          chainId: Number(d.chain_id || ROBINHOOD_NETWORKS.testnet.chainId),
          chainName: String(d.chain_name || ROBINHOOD_NETWORKS.testnet.name),
          contractAddress: String(d.contract_address || ''),
          tokenId: String(d.token_id || ''),
          txHash: String(d.tx_hash || ''),
          simulated: Number(d.simulated ?? 1) !== 0
        },
        mintedAt: String(d.minted_at || '')
      };
    });

  const normalizedCameraSnapshots = [...(cameraSnapshots || [])]
    .filter((c) => c?.id && Number(c.deleted || 0) === 0)
    .sort(
      (a, b) =>
        String(a.created_at || '').localeCompare(String(b.created_at || '')) ||
        String(a.id).localeCompare(String(b.id))
    )
    .map((c) => {
      const uid = String(c.user_sub || '');
      const ownerUser = userById.get(uid) || null;
      const pid = String(c.parcel_id || '').toUpperCase();
      const metadataCid = String(c.ipfs_metadata_cid || '').trim();
      const imageCid = String(c.ipfs_image_cid || '').trim();
      const isSimulated = Number(c.simulated_chain ?? 1) !== 0;
      const recipientAddress = normalizeWalletAddress(ownerUser?.payoutAddress || ownerUser?.walletAddress || '');
      const metadataUri = metadataCid ? `ipfs://${metadataCid}` : '';
      const includedForGenesis = Boolean(
        recipientAddress && metadataUri && (!isSimulated || includeSimulatedWithIpfs)
      );
      const lat = Number(c.lat);
      const lng = Number(c.lng);
      return {
        snapshotId: String(c.id),
        parcelId: pid,
        landParcelBytes32: pid ? resolveParcelBytes32(pid) : ethers.ZeroHash,
        sculptureId: String(c.sculpture_id || ''),
        sculptureIdHash: c.sculpture_id ? resolveIdBytes32(c.sculpture_id) : ethers.ZeroHash,
        landName: String(c.land_name || ''),
        modelName: String(c.model_name || ''),
        ownerHandle:
          ownerUser?.handle ||
          sanitizePublicHandle(c.username ? `@${String(c.username).replace(/^@+/, '')}` : '', {
            isPublic: ownerUser ? ownerUser.isPublic : true
          }),
        recipientAddress,
        ipfsMetadataCid: metadataCid,
        ipfsImageCid: imageCid,
        metadataUri,
        latE6: Number.isFinite(lat) ? Math.round(lat * 1e6) : 0,
        lngE6: Number.isFinite(lng) ? Math.round(lng * 1e6) : 0,
        royaltyBps: Number(c.royalty_bps ?? TRANSACTION_FEES.platformBps),
        includedForGenesis,
        testnet: {
          chainId: Number(c.chain_id || ROBINHOOD_NETWORKS.testnet.chainId),
          chainName: String(c.chain_name || ROBINHOOD_NETWORKS.testnet.name),
          contractAddress: String(c.contract_address || ''),
          tokenId: String(c.token_id || ''),
          txHash: String(c.tx_hash || ''),
          simulatedChain: isSimulated
        },
        createdAt: String(c.created_at || '')
      };
    });

  const eligibleParcels = allParcels.filter((p) => p.includedForGenesis);
  const eligibleSculptures = eligibleParcels.flatMap((p) =>
    p.sculptures.filter((s) => s.includedForGenesis)
  );
  const eligibleLandDeeds = normalizedLandDeeds.filter((d) => d.includedForGenesis);
  const eligibleCameraSnapshots = normalizedCameraSnapshots.filter((c) => c.includedForGenesis);
  const tierCounts = {
    permanent_irl: allParcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.PERMANENT_IRL).length,
    built_active: allParcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.BUILT_ACTIVE).length,
    empty_unbuilt: allParcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.EMPTY_UNBUILT).length,
    excluded: allParcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.EXCLUDED).length
  };

  const uniqueWallets = new Set();
  for (const p of eligibleParcels) {
    if (p.ownerWalletAddress) uniqueWallets.add(p.ownerWalletAddress.toLowerCase());
    if (p.firstSpark?.address) uniqueWallets.add(p.firstSpark.address.toLowerCase());
    for (const s of p.sculptures) {
      if (s.includedForGenesis && s.recipientAddress) {
        uniqueWallets.add(s.recipientAddress.toLowerCase());
      }
    }
  }
  for (const d of eligibleLandDeeds) {
    if (d.ownerAddress) uniqueWallets.add(d.ownerAddress.toLowerCase());
  }
  for (const c of eligibleCameraSnapshots) {
    if (c.recipientAddress) uniqueWallets.add(c.recipientAddress.toLowerCase());
  }

  const normalizedAnchor = sourceAnchor
    ? {
        blockNumber: sourceAnchor.blockNumber != null ? Number(sourceAnchor.blockNumber) : null,
        blockHash: String(sourceAnchor.blockHash || ''),
        blockTimestamp: String(sourceAnchor.blockTimestamp || ''),
        contractAddresses: sourceAnchor.contractAddresses || {}
      }
    : null;

  const canonicalCore = {
    schemaVersion: SNAPSHOT_SCHEMA_VERSION,
    sourceNetwork: ROBINHOOD_NETWORKS[sourceNetwork] || ROBINHOOD_NETWORKS.testnet,
    targetNetwork: ROBINHOOD_NETWORKS[targetNetwork] || ROBINHOOD_NETWORKS.mainnet,
    sourceAnchor: normalizedAnchor,
    inclusionMode,
    includeSimulatedWithIpfs: Boolean(includeSimulatedWithIpfs),
    parcels: allParcels,
    landDeeds: normalizedLandDeeds,
    cameraSnapshots: normalizedCameraSnapshots
  };

  const manifestSha256 = await sha256HexUtf8(stableStringify(canonicalCore));
  const merkle = await computeSnapshotMerkleTree(canonicalCore, { includeProofs: false });

  const simulatedOnEligible = eligibleSculptures.filter((s) => s.testnet?.simulatedChain).length;
  const onChainOnEligible = eligibleSculptures.length - simulatedOnEligible;

  const snapshot = {
    ...canonicalCore,
    capturedAt,
    manifestSha256,
    merkleRoot: merkle.root,
    merkleAlgorithm: merkle.algorithm,
    merkleLeafCount: merkle.leafCount,
    summary: {
      totalParcelsScanned: allParcels.length,
      eligibleParcelsCount: eligibleParcels.length,
      eligibleSculpturesCount: eligibleSculptures.length,
      eligibleSculpturesOnChainCount: onChainOnEligible,
      eligibleSculpturesSimulatedCount: simulatedOnEligible,
      totalLandDeedsScanned: normalizedLandDeeds.length,
      eligibleLandDeedsCount: eligibleLandDeeds.length,
      totalCameraSnapshotsScanned: normalizedCameraSnapshots.length,
      eligibleCameraSnapshotsCount: eligibleCameraSnapshots.length,
      openMarketplaceListingsCount: Number(openMarketplaceListingsCount || 0),
      openLandListingsCount: Number(openLandListingsCount || 0),
      unverifiedCustomPayoutsCount: unverifiedPayoutUsers.length,
      uniqueRecipientWallets: uniqueWallets.size,
      tierCounts
    }
  };

  snapshot.readiness = evaluateMainnetReadiness(snapshot, { gasPriceGwei, unverifiedPayoutUsers });
  return snapshot;
}

export async function verifySnapshotIntegrity(snapshot) {
  if (!snapshot || typeof snapshot !== 'object') {
    return { valid: false, reason: 'Missing snapshot object' };
  }
  if (snapshot.schemaVersion === LEGACY_SNAPSHOT_SCHEMA_VERSION) {
    const legacyCore = {
      schemaVersion: snapshot.schemaVersion,
      sourceNetwork: snapshot.sourceNetwork,
      targetNetwork: snapshot.targetNetwork,
      inclusionMode: snapshot.inclusionMode,
      parcels: snapshot.parcels
    };
    const computed = await sha256HexUtf8(stableStringify(legacyCore));
    if (computed !== snapshot.manifestSha256) {
      return {
        valid: false,
        reason: `Checksum mismatch (expected ${snapshot.manifestSha256}, computed ${computed})`
      };
    }
    return { valid: true, manifestSha256: computed, schemaVersion: snapshot.schemaVersion };
  }
  if (snapshot.schemaVersion !== SNAPSHOT_SCHEMA_VERSION) {
    return { valid: false, reason: `Unsupported schemaVersion: ${snapshot.schemaVersion}` };
  }
  const core = {
    schemaVersion: snapshot.schemaVersion,
    sourceNetwork: snapshot.sourceNetwork,
    targetNetwork: snapshot.targetNetwork,
    sourceAnchor: snapshot.sourceAnchor ?? null,
    inclusionMode: snapshot.inclusionMode,
    includeSimulatedWithIpfs: Boolean(snapshot.includeSimulatedWithIpfs),
    parcels: snapshot.parcels || [],
    landDeeds: snapshot.landDeeds || [],
    cameraSnapshots: snapshot.cameraSnapshots || []
  };
  const computed = await sha256HexUtf8(stableStringify(core));
  if (computed !== snapshot.manifestSha256) {
    return {
      valid: false,
      reason: `Checksum mismatch (expected ${snapshot.manifestSha256}, computed ${computed})`
    };
  }
  const merkle = await computeSnapshotMerkleTree(core, { includeProofs: false });
  if (snapshot.merkleRoot && merkle.root !== snapshot.merkleRoot) {
    return {
      valid: false,
      reason: `Merkle root mismatch (expected ${snapshot.merkleRoot}, computed ${merkle.root})`
    };
  }
  return {
    valid: true,
    manifestSha256: computed,
    merkleRoot: merkle.root,
    merkleLeafCount: merkle.leafCount,
    schemaVersion: snapshot.schemaVersion
  };
}

/**
 * Verifies a serialized snapshot object contains zero PII, encrypted wallet payloads, pairing codes, or inline binary blobs.
 */
export function auditSnapshotZeroPii(snapshot) {
  const issues = [];
  const raw = typeof snapshot === 'string' ? snapshot : JSON.stringify(snapshot || {});
  if (raw.includes('encrypted_wallet_json') || raw.includes('"ciphertext"')) {
    issues.push('Contains encrypted wallet JSON markers');
  }
  if (raw.includes('inline_b64') || raw.includes('data:image/') || raw.includes('data:model/')) {
    issues.push('Contains inline base64 media payload');
  }
  const emailMatch = raw.match(EMAIL_LIKE_RE);
  if (emailMatch) {
    issues.push(`Contains email-like string (${emailMatch[0].slice(0, 3)}***)`);
  }
  const pairingMatch = raw.match(PAIRING_CODE_RE);
  if (pairingMatch) {
    issues.push('Contains raw GLP- pairing code');
  }
  return { clean: issues.length === 0, issues };
}

/**
 * Audits snapshot data for mainnet cutover blockers, warnings, and 6-contract + replay gas budget.
 */
export function evaluateMainnetReadiness(snapshot, { gasPriceGwei = 0.1, unverifiedPayoutUsers = [] } = {}) {
  const blockers = [];
  const warnings = [];
  const parcels = Array.isArray(snapshot?.parcels) ? snapshot.parcels : [];
  const landDeeds = Array.isArray(snapshot?.landDeeds) ? snapshot.landDeeds : [];
  const cameraSnapshots = Array.isArray(snapshot?.cameraSnapshots) ? snapshot.cameraSnapshots : [];
  const eligible = parcels.filter((p) => p.includedForGenesis);
  const emptyUnbuilt = parcels.filter((p) => p.eligibilityTier === ELIGIBILITY_TIERS.EMPTY_UNBUILT);

  let mintTxCount = 0;
  let awakenTxCount = 0;
  let simulatedCount = 0;
  let customModelCount = 0;
  let deedTxCount = 0;
  let snapshotTxCount = 0;

  for (const p of eligible) {
    if (!p.ownerWalletAddress || !ethers.isAddress(p.ownerWalletAddress)) {
      blockers.push(`Parcel ${p.parcelId} ("${p.customName || 'Unnamed'}") has invalid ownerWalletAddress`);
    }
    if (p.eligibilityTier === ELIGIBILITY_TIERS.PERMANENT_IRL) {
      awakenTxCount += 1;
    }
    for (const s of p.sculptures || []) {
      if (s.includedForGenesis === false) continue;
      mintTxCount += 1;
      if (s.customModel) customModelCount += 1;
      if (!s.recipientAddress || !ethers.isAddress(s.recipientAddress)) {
        blockers.push(`Sculpture ${s.sculptureId} ("${s.title}") has invalid recipientAddress`);
      }
      if (!s.ipfsMetadataCid || !s.metadataUri.startsWith('ipfs://')) {
        blockers.push(`Sculpture ${s.sculptureId} ("${s.title}") is missing a pinned ipfsMetadataCid`);
      }
      if (!BYTES32_HEX_RE.test(String(s.proofHash || ''))) {
        blockers.push(`Sculpture ${s.sculptureId} ("${s.title}") has invalid bytes32 proofHash`);
      }
      if (s.testnet?.simulatedChain) {
        simulatedCount += 1;
        warnings.push(
          `Sculpture ${s.sculptureId} ("${s.title}") was pre-chain/simulated on testnet (will mint real on mainnet)`
        );
      }
    }
  }

  for (const d of landDeeds) {
    if (!d.includedForGenesis) continue;
    deedTxCount += 1;
    if (!d.ownerAddress || !ethers.isAddress(d.ownerAddress)) {
      blockers.push(`Land Deed ${d.parcelId} has invalid ownerAddress`);
    }
    if (!d.metadataUri) {
      warnings.push(`Land Deed ${d.parcelId} has empty metadataUri — verify metadata before deed replay`);
    }
  }

  for (const c of cameraSnapshots) {
    if (!c.includedForGenesis) continue;
    snapshotTxCount += 1;
    if (!c.recipientAddress || !ethers.isAddress(c.recipientAddress)) {
      blockers.push(`Camera Snapshot ${c.snapshotId} has invalid recipientAddress`);
    }
  }

  const openMarket = Number(snapshot?.summary?.openMarketplaceListingsCount || 0);
  const openLandMarket = Number(snapshot?.summary?.openLandListingsCount || 0);
  if (openMarket + openLandMarket > 0) {
    warnings.push(
      `${openMarket} open sculpture listing(s) and ${openLandMarket} open land deed listing(s) must be expired/cancelled during the cutover freeze window before mainnet remap.`
    );
  }

  if (unverifiedPayoutUsers.length > 0) {
    warnings.push(
      `${unverifiedPayoutUsers.length} account(s) have a custom payout address without a matching EIP-191 proof in payout_address_proofs.`
    );
  }

  for (const p of emptyUnbuilt) {
    warnings.push(
      `Empty unbuilt land ${p.parcelId} ("${p.customName || 'Unnamed'}", ${p.ownerHandle || 'owner'}) has 0 artworks — excluded from "${snapshot.inclusionMode}" genesis mint unless art is placed before cutoff`
    );
  }

  const deployGasUnits =
    CONTRACT_DEPLOYMENT_ORDER.reduce((sum, c) => sum + c.deployGasEstimate, 0) + 400_000; // +400k cross-contract wiring
  const replayGasUnits =
    mintTxCount * 260_000 +
    awakenTxCount * 140_000 +
    deedTxCount * 250_000 +
    snapshotTxCount * 230_000;
  const estimatedGasUnits = deployGasUnits + replayGasUnits;
  const effectiveGwei = Math.max(0.01, Number(gasPriceGwei) || 0.1);
  const estimatedEthBuffered = Number((estimatedGasUnits * effectiveGwei * 1e-9 * 1.35).toFixed(6));

  return {
    readyForMainnetGenesis: blockers.length === 0 && eligible.length > 0,
    blockers,
    warnings,
    metrics: {
      contractsToDeploy: CONTRACT_DEPLOYMENT_ORDER.length,
      eligibleParcels: eligible.length,
      eligibleSculptures: mintTxCount,
      eligibleLandDeeds: deedTxCount,
      eligibleCameraSnapshots: snapshotTxCount,
      permanentIrlParcels: awakenTxCount,
      custom3dModelSculptures: customModelCount,
      simulatedTestnetSculptures: simulatedCount,
      emptyUnbuiltParcels: emptyUnbuilt.length,
      totalReplayTransactions: mintTxCount + awakenTxCount + deedTxCount + snapshotTxCount,
      deployGasUnits,
      replayGasUnits,
      estimatedGasUnits,
      gasPriceGweiAssumed: effectiveGwei,
      recommendedRelayerEthBuffer: Math.max(0.03, estimatedEthBuffered)
    }
  };
}

/**
 * Generates a human-readable Markdown readiness report using canonical `0x6...0Fe5` explorer links.
 */
export function renderMainnetReadinessMarkdown(snapshot) {
  const s = snapshot.summary;
  const r = snapshot.readiness || evaluateMainnetReadiness(snapshot);
  const sourceChainId = snapshot.sourceNetwork?.chainId || ROBINHOOD_NETWORKS.testnet.chainId;
  const lines = [
    '# SPRAY.LAND — Testnet-to-Mainnet Genesis Snapshot Report',
    '',
    `- **Schema Version**: \`${snapshot.schemaVersion}\``,
    `- **Captured At**: \`${snapshot.capturedAt}\``,
    `- **Source Network**: ${snapshot.sourceNetwork.name} (\`chainId: ${sourceChainId}\`)`,
    `- **Target Network**: ${snapshot.targetNetwork.name} (\`chainId: ${snapshot.targetNetwork.chainId}\`)`,
    ...(snapshot.sourceAnchor?.blockNumber != null
      ? [
          `- **Testnet Anchor Block**: \`#${snapshot.sourceAnchor.blockNumber}\` (\`${snapshot.sourceAnchor.blockHash || 'n/a'}\`)`
        ]
      : []),
    `- **Inclusion Mode**: \`${snapshot.inclusionMode}\` (include pre-chain with valid IPFS: \`${Boolean(snapshot.includeSimulatedWithIpfs)}\`)`,
    `- **Integrity SHA-256**: \`${snapshot.manifestSha256}\``,
    ...(snapshot.merkleRoot
      ? [`- **Merkle Root (${snapshot.merkleLeafCount || 0} leaves)**: \`${snapshot.merkleRoot}\``]
      : []),
    `- **Mainnet Readiness**: ${r.readyForMainnetGenesis ? '✅ **READY (0 blockers)**' : `❌ **BLOCKED (${r.blockers.length} blockers)**`}`,
    '',
    '## Summary',
    '',
    '| Metric | Count |',
    '|---|---:|',
    `| Total Active Parcels Scanned | ${s.totalParcelsScanned} |`,
    `| Tier A — Permanent IRL Art-Minted Parcels | ${s.tierCounts.permanent_irl} |`,
    `| Tier B — Built Active Parcels (≥1 Art) | ${s.tierCounts.built_active} |`,
    `| Tier C — Empty Pre-Claimed Parcels (0 Art) | ${s.tierCounts.empty_unbuilt} |`,
    `| Excluded / Archived / Expired | ${s.tierCounts.excluded} |`,
    `| **Eligible Genesis Parcels** | **${s.eligibleParcelsCount}** |`,
    `| **Eligible Genesis Sculptures (GLAND)** | **${s.eligibleSculpturesCount}** |`,
    `| — Already On-Chain on Testnet | ${s.eligibleSculpturesOnChainCount ?? s.eligibleSculpturesCount} |`,
    `| — Pre-Chain / Simulated (Valid IPFS) | ${s.eligibleSculpturesSimulatedCount ?? 0} |`,
    `| **Eligible Land Deeds (SLAND)** | **${s.eligibleLandDeedsCount ?? 0}** |`,
    `| **Eligible Camera Snapshots (SSNAP)** | **${s.eligibleCameraSnapshotsCount ?? 0}** |`,
    `| Unique Artist / Land Holder Wallets | ${s.uniqueRecipientWallets} |`,
    `| Total Contracts to Deploy | ${r.metrics.contractsToDeploy} |`,
    `| Total Genesis Replay Transactions | ${r.metrics.totalReplayTransactions} |`,
    `| Recommended Relayer ETH Buffer | ${r.metrics.recommendedRelayerEthBuffer} ETH |`,
    '',
    '## Parcel Eligibility Breakdown',
    '',
    '| Parcel ID | Name | Owner | Tier | Artworks | Included | Notes |',
    '|---|---|---|---|---:|:---:|---|'
  ];

  for (const p of snapshot.parcels) {
    const label = String(p.customName || '(Unnamed)').replace(/\|/g, '\\|');
    const walletLink = p.ownerWalletAddress
      ? formatMarkdownChainLink(p.ownerWalletAddress, { kind: 'address', chainId: sourceChainId })
      : '—';
    const ownerCell = p.ownerHandle ? `${p.ownerHandle} (${walletLink})` : walletLink;
    lines.push(
      `| \`${p.parcelId}\` | ${label} | ${ownerCell} | \`${p.eligibilityTier}\` | ${p.visibleSculptureCount} | ${p.includedForGenesis ? '✅' : '⏭️'} | ${p.eligibilityReason} |`
    );
  }

  if (r.blockers.length > 0) {
    lines.push('', '## ❌ Blockers (Must Fix Before Mainnet Cutover)', '');
    for (const b of r.blockers) lines.push(`- ${b}`);
  }
  if (r.warnings.length > 0) {
    lines.push('', '## ⚠️ Pre-Cutover Notes & Warnings', '');
    for (const w of r.warnings) lines.push(`- ${w}`);
  }

  lines.push(
    '',
    '## Mainnet Cutover Runbook',
    '',
    '1. Enable `MAINNET_CUTOVER_FREEZE = "true"`, run `mainnet-freeze-listings.sql`, and record a Cloudflare D1 Time Travel bookmark + `npm run dr:backup`.',
    '2. Export & publish frozen Snapshot v2 (with `--check-ipfs --out-public ../sprayland-snapshot/snapshots/mainnet-genesis`) and tag `v1.0.0-genesis`.',
    '3. Deploy all 6 contracts in dependency order: `ROBINHOOD_NETWORK=mainnet node contracts/deploy-all.mjs --execute --confirm-mainnet-chain-4663`, then verify on Blockscout with `node contracts/verify-blockscout.mjs --network mainnet`.',
    '4. Verify dry-run replay: `ROBINHOOD_NETWORK=mainnet npm run mainnet:replay:dry`.',
    '5. Execute idempotent genesis replay (sculptures, `activateLandByHuman`, Land Deeds, Camera Snapshots): `ROBINHOOD_NETWORK=mainnet node scripts/replay-mainnet-genesis.mjs --execute --confirm-mainnet-chain-4663`.',
    '6. Transfer `Ownable` ownership of all 6 contracts to your multisig / hardware wallet and commit `receipts/mainnet-genesis-receipts.json` (tag `v1.0.0-migrated`).',
    '7. Apply `worker/migrations/0031_mainnet_genesis_receipts.sql` + `snapshots/mainnet-db-remap.sql` (preserving original `testnet_*` provenance columns), update the 6 `ROBINHOOD_*` addresses & flip `ROBINHOOD_NETWORK = "mainnet"`, lift freeze, and run `scripts/notify-mainnet-migration.mjs --phase migrated`.',
    ''
  );
  return lines.join('\n');
}

function sqlEscape(val) {
  return String(val ?? '').replace(/'/g, "''");
}

/**
 * Generates SQL to cleanly expire open testnet marketplace orders during the cutover freeze window.
 */
export function buildFreezeListingsSql({ frozenAt = new Date().toISOString() } = {}) {
  const ts = sqlEscape(frozenAt);
  return [
    '-- SPRAY.LAND Pre-Cutover Freeze: expire open testnet marketplace listings',
    `-- Generated At: ${frozenAt}`,
    `UPDATE marketplace_listings SET status = 'cancelled_mainnet_cutover', updated_at = '${ts}' WHERE status IN ('active', 'open');`,
    `UPDATE land_marketplace_listings SET status = 'cancelled_mainnet_cutover', updated_at = '${ts}' WHERE status IN ('active', 'open');`,
    ''
  ].join('\n');
}

/**
 * Generates idempotent, provenance-preserving D1 SQL to remap replayed sculptures,
 * Land Deeds, and Camera Snapshots to Robinhood Chain Mainnet while retaining original testnet tx history.
 */
export function buildMainnetRemapSql({
  contractAddress,
  landDeedContractAddress = '',
  snapshotContractAddress = '',
  chainId = 4663,
  chainName = 'Robinhood Chain',
  snapshotTag = 'v1.0.0-migrated',
  migratedAt = new Date().toISOString(),
  mintedRecords = [],
  deedRecords = [],
  snapshotRecords = [],
  awakenedRecords = []
}) {
  const ts = sqlEscape(migratedAt);
  const tag = sqlEscape(snapshotTag);
  const lines = [
    '-- SPRAY.LAND Mainnet Genesis D1 Remap SQL (Provenance-Preserving & Idempotent)',
    `-- Target Chain: ${chainName} (chainId ${Number(chainId)})`,
    `-- GraffilandNFT (GLAND): ${contractAddress || 'n/a'}`,
    ...(landDeedContractAddress ? [`-- GraffilandLandDeed (SLAND): ${landDeedContractAddress}`] : []),
    ...(snapshotContractAddress ? [`-- GraffilandSnapshotNFT (SSNAP): ${snapshotContractAddress}`] : []),
    `-- Generated At: ${migratedAt}`,
    ''
  ];

  for (const rec of mintedRecords) {
    const id = sqlEscape(rec.sculptureId);
    const parcelId = sqlEscape(rec.parcelId || '');
    const recipient = sqlEscape(rec.recipientAddress || '');
    const tokenId = sqlEscape(rec.mainnetTokenId);
    const txHash = sqlEscape(rec.mainnetTxHash);
    const prevChain = Number(rec.testnetChainId || 46630);
    const prevContract = sqlEscape(rec.testnetContractAddress || '');
    const prevToken = sqlEscape(rec.testnetTokenId || '');
    const prevTx = sqlEscape(rec.testnetTxHash || '');
    const blockNum = rec.mainnetBlockNumber != null ? Number(rec.mainnetBlockNumber) : 0;
    const receiptId = sqlEscape(`sculpture:${rec.sculptureId}`);
    lines.push(
      `UPDATE sculptures SET chain_id = ${Number(chainId)}, chain_name = '${sqlEscape(chainName)}', contract_address = '${sqlEscape(contractAddress)}', token_id = '${tokenId}', tx_hash = '${txHash}', simulated_chain = 0, testnet_chain_id = COALESCE(testnet_chain_id, chain_id), testnet_contract_address = CASE WHEN COALESCE(testnet_contract_address, '') = '' THEN COALESCE(contract_address, '') ELSE testnet_contract_address END, testnet_token_id = CASE WHEN COALESCE(testnet_token_id, '') = '' THEN COALESCE(token_id, '') ELSE testnet_token_id END, testnet_tx_hash = CASE WHEN COALESCE(testnet_tx_hash, '') = '' THEN COALESCE(tx_hash, '') ELSE testnet_tx_hash END WHERE id = '${id}';`
    );
    lines.push(
      `INSERT INTO mainnet_genesis_receipts (id, asset_type, asset_id, parcel_id, recipient_address, testnet_chain_id, testnet_contract_address, testnet_token_id, testnet_tx_hash, mainnet_chain_id, mainnet_contract_address, mainnet_token_id, mainnet_tx_hash, mainnet_block_number, snapshot_tag, migrated_at) VALUES ('${receiptId}', 'sculpture', '${id}', '${parcelId}', '${recipient}', ${prevChain}, '${prevContract}', '${prevToken}', '${prevTx}', ${Number(chainId)}, '${sqlEscape(contractAddress)}', '${tokenId}', '${txHash}', ${blockNum}, '${tag}', '${ts}') ON CONFLICT(id) DO UPDATE SET mainnet_token_id = excluded.mainnet_token_id, mainnet_tx_hash = excluded.mainnet_tx_hash, mainnet_block_number = excluded.mainnet_block_number, migrated_at = excluded.migrated_at;`
    );
  }

  for (const rec of deedRecords) {
    const pid = sqlEscape(rec.parcelId);
    const targetContract = sqlEscape(rec.mainnetContractAddress || landDeedContractAddress);
    const recipient = sqlEscape(rec.ownerAddress || '');
    const tokenId = sqlEscape(rec.mainnetTokenId);
    const txHash = sqlEscape(rec.mainnetTxHash);
    const blockNum = rec.mainnetBlockNumber != null ? Number(rec.mainnetBlockNumber) : 0;
    const receiptId = sqlEscape(`land_deed:${rec.parcelId}`);
    lines.push(
      `UPDATE land_deed_nfts SET testnet_chain_id = COALESCE(testnet_chain_id, chain_id), testnet_contract_address = CASE WHEN COALESCE(testnet_contract_address, '') = '' THEN COALESCE(contract_address, '') ELSE testnet_contract_address END, testnet_token_id = CASE WHEN COALESCE(testnet_token_id, '') = '' THEN COALESCE(token_id, '') ELSE testnet_token_id END, testnet_tx_hash = CASE WHEN COALESCE(testnet_tx_hash, '') = '' THEN COALESCE(tx_hash, '') ELSE testnet_tx_hash END, chain_id = ${Number(chainId)}, chain_name = '${sqlEscape(chainName)}', contract_address = '${targetContract}', token_id = '${tokenId}', tx_hash = '${txHash}', simulated = 0, updated_at = '${ts}' WHERE parcel_id = '${pid}';`
    );
    lines.push(
      `INSERT INTO mainnet_genesis_receipts (id, asset_type, asset_id, parcel_id, recipient_address, testnet_chain_id, testnet_contract_address, testnet_token_id, testnet_tx_hash, mainnet_chain_id, mainnet_contract_address, mainnet_token_id, mainnet_tx_hash, mainnet_block_number, snapshot_tag, migrated_at) VALUES ('${receiptId}', 'land_deed', '${pid}', '${pid}', '${recipient}', ${Number(rec.testnetChainId || 46630)}, '${sqlEscape(rec.testnetContractAddress || '')}', '${sqlEscape(rec.testnetTokenId || '')}', '${sqlEscape(rec.testnetTxHash || '')}', ${Number(chainId)}, '${targetContract}', '${tokenId}', '${txHash}', ${blockNum}, '${tag}', '${ts}') ON CONFLICT(id) DO UPDATE SET mainnet_token_id = excluded.mainnet_token_id, mainnet_tx_hash = excluded.mainnet_tx_hash, mainnet_block_number = excluded.mainnet_block_number, migrated_at = excluded.migrated_at;`
    );
  }

  for (const rec of snapshotRecords) {
    const sid = sqlEscape(rec.snapshotId);
    const pid = sqlEscape(rec.parcelId || '');
    const targetContract = sqlEscape(rec.mainnetContractAddress || snapshotContractAddress);
    const recipient = sqlEscape(rec.recipientAddress || '');
    const tokenId = sqlEscape(rec.mainnetTokenId);
    const txHash = sqlEscape(rec.mainnetTxHash);
    const blockNum = rec.mainnetBlockNumber != null ? Number(rec.mainnetBlockNumber) : 0;
    const receiptId = sqlEscape(`camera_snapshot:${rec.snapshotId}`);
    lines.push(
      `UPDATE camera_snapshots SET testnet_chain_id = COALESCE(testnet_chain_id, chain_id), testnet_contract_address = CASE WHEN COALESCE(testnet_contract_address, '') = '' THEN COALESCE(contract_address, '') ELSE testnet_contract_address END, testnet_token_id = CASE WHEN COALESCE(testnet_token_id, '') = '' THEN COALESCE(token_id, '') ELSE testnet_token_id END, testnet_tx_hash = CASE WHEN COALESCE(testnet_tx_hash, '') = '' THEN COALESCE(tx_hash, '') ELSE testnet_tx_hash END, chain_id = ${Number(chainId)}, chain_name = '${sqlEscape(chainName)}', contract_address = '${targetContract}', token_id = '${tokenId}', tx_hash = '${txHash}', simulated_chain = 0, updated_at = '${ts}' WHERE id = '${sid}';`
    );
    lines.push(
      `INSERT INTO mainnet_genesis_receipts (id, asset_type, asset_id, parcel_id, recipient_address, testnet_chain_id, testnet_contract_address, testnet_token_id, testnet_tx_hash, mainnet_chain_id, mainnet_contract_address, mainnet_token_id, mainnet_tx_hash, mainnet_block_number, snapshot_tag, migrated_at) VALUES ('${receiptId}', 'camera_snapshot', '${sid}', '${pid}', '${recipient}', ${Number(rec.testnetChainId || 46630)}, '${sqlEscape(rec.testnetContractAddress || '')}', '${sqlEscape(rec.testnetTokenId || '')}', '${sqlEscape(rec.testnetTxHash || '')}', ${Number(chainId)}, '${targetContract}', '${tokenId}', '${txHash}', ${blockNum}, '${tag}', '${ts}') ON CONFLICT(id) DO UPDATE SET mainnet_token_id = excluded.mainnet_token_id, mainnet_tx_hash = excluded.mainnet_tx_hash, mainnet_block_number = excluded.mainnet_block_number, migrated_at = excluded.migrated_at;`
    );
  }

  for (const rec of awakenedRecords) {
    const pid = sqlEscape(rec.parcelId);
    const receiptId = sqlEscape(`land_awakening:${rec.parcelId}`);
    lines.push(
      `INSERT INTO mainnet_genesis_receipts (id, asset_type, asset_id, parcel_id, recipient_address, testnet_chain_id, testnet_contract_address, testnet_token_id, testnet_tx_hash, mainnet_chain_id, mainnet_contract_address, mainnet_token_id, mainnet_tx_hash, mainnet_block_number, snapshot_tag, migrated_at) VALUES ('${receiptId}', 'land_awakening', '${pid}', '${pid}', '${sqlEscape(rec.firstHumanArtist || '')}', ${Number(rec.testnetChainId || 46630)}, '', '', '', ${Number(chainId)}, '${sqlEscape(contractAddress)}', '', '${sqlEscape(rec.mainnetTxHash)}', ${Number(rec.mainnetBlockNumber || 0)}, '${tag}', '${ts}') ON CONFLICT(id) DO UPDATE SET mainnet_tx_hash = excluded.mainnet_tx_hash, mainnet_block_number = excluded.mainnet_block_number, migrated_at = excluded.migrated_at;`
    );
  }

  return `${lines.join('\n')}\n`;
}

/**
 * Generates emergency rollback SQL restoring preserved testnet provenance columns back to active fields.
 */
export function buildMainnetRollbackSql({ snapshotTag = 'v1.0.0-migrated' } = {}) {
  const tag = sqlEscape(snapshotTag);
  return [
    '-- SPRAY.LAND Emergency Mainnet Cutover Rollback SQL',
    '-- Restores original testnet chain_id, contract_address, token_id, and tx_hash from preserved columns.',
    `UPDATE sculptures SET chain_id = testnet_chain_id, chain_name = 'Robinhood Chain Testnet', contract_address = testnet_contract_address, token_id = testnet_token_id, tx_hash = testnet_tx_hash WHERE id IN (SELECT asset_id FROM mainnet_genesis_receipts WHERE asset_type = 'sculpture' AND snapshot_tag = '${tag}') AND testnet_chain_id IS NOT NULL;`,
    `UPDATE land_deed_nfts SET chain_id = testnet_chain_id, chain_name = 'Robinhood Chain Testnet', contract_address = testnet_contract_address, token_id = testnet_token_id, tx_hash = testnet_tx_hash WHERE parcel_id IN (SELECT asset_id FROM mainnet_genesis_receipts WHERE asset_type = 'land_deed' AND snapshot_tag = '${tag}') AND testnet_chain_id IS NOT NULL;`,
    `UPDATE camera_snapshots SET chain_id = testnet_chain_id, chain_name = 'Robinhood Chain Testnet', contract_address = testnet_contract_address, token_id = testnet_token_id, tx_hash = testnet_tx_hash WHERE id IN (SELECT asset_id FROM mainnet_genesis_receipts WHERE asset_type = 'camera_snapshot' AND snapshot_tag = '${tag}') AND testnet_chain_id IS NOT NULL;`,
    ''
  ].join('\n');
}
