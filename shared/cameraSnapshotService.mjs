import { ethers } from 'ethers';
import { CAMERA_SNAPSHOT_POLICY, TRANSACTION_FEES } from './constants.mjs';
import { buildParcelShareUrl, resolveLandDisplayName } from './landVolume.mjs';
import {
  notifyLandSnapshotCaptured,
  notifySnapshotOptInRequired,
  notifySnapshotReady
} from './notificationService.mjs';
import { resolvePublicUserHandle } from './userDisplay.mjs';

export const DEFAULT_SIMULATED_SNAPSHOT_CONTRACT =
  '0x0000000000000000000000000000000051A954A9';

export const SNAPSHOT_NFT_ABI = [
  'function mintSnapshot(address recipient, string calldata metadataURI, bytes32 landParcelId, bytes32 sculptureIdHash, int32 latE6, int32 lngE6) external returns (uint256)',
  'function autoMintCount(address account) external view returns (uint256)',
  'function remainingAutoMints(address account) external view returns (uint256)',
  'function maxAutoMintsPerAccount() external view returns (uint256)',
  'function RESALE_FEE_BPS() external view returns (uint96)',
  'function TOTAL_TX_FEE_BPS() external view returns (uint96)',
  'event SnapshotMinted(uint256 indexed tokenId, address indexed recipient, bytes32 indexed landParcelId, bytes32 sculptureIdHash, string tokenURI, int32 latE6, int32 lngE6)'
];

const DATA_IMAGE_RE = /^data:image\/(png|jpeg|jpg|webp);base64,([A-Za-z0-9+/=\s]+)$/i;
const HTTPS_OR_API_URL_RE = /^(https?:\/\/|\/api\/media\/)/i;

function makeError(message, statusCode = 400, extra = {}) {
  const err = new Error(message);
  /** @type {any} */ (err).statusCode = statusCode;
  /** @type {any} */ (err).extra = extra;
  return err;
}

function normalizeParcelId(raw) {
  return String(raw || '').trim().toUpperCase().slice(0, 32);
}

function sanitizeShortText(raw, maxLen = 80) {
  return String(raw || '')
    .replace(/[\r\n\t]+/g, ' ')
    .replace(/\s{2,}/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function safeJsonObj(raw) {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) return raw;
  try {
    const parsed = JSON.parse(String(raw || '{}'));
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function estimateBase64Bytes(b64) {
  const clean = String(b64 || '').replace(/\s+/g, '');
  if (!clean) return 0;
  const padding = clean.endsWith('==') ? 2 : clean.endsWith('=') ? 1 : 0;
  return Math.max(0, Math.floor((clean.length * 3) / 4) - padding);
}

export function validateSnapshotImagePayload(raw, { maxBytes = CAMERA_SNAPSHOT_POLICY.maxSnapshotImageBytes, allowEmpty = false } = {}) {
  const str = String(raw || '').trim();
  if (!str) {
    if (allowEmpty) return { ok: true, value: '', byteLength: 0, isDataUrl: false };
    return { ok: false, error: 'Snapshot image is required.' };
  }
  if (str.startsWith('data:')) {
    const m = str.match(DATA_IMAGE_RE);
    if (!m) {
      return { ok: false, error: 'Snapshot image must be a valid PNG, JPEG, or WebP data URL.' };
    }
    const byteLength = estimateBase64Bytes(m[2]);
    if (byteLength <= 0 || byteLength > maxBytes) {
      return {
        ok: false,
        error: `Snapshot image exceeds maximum size (${Math.round(maxBytes / 1024 / 1024 * 10) / 10} MB).`
      };
    }
    return { ok: true, value: str, byteLength, isDataUrl: true };
  }
  if (HTTPS_OR_API_URL_RE.test(str) && str.length <= 2048) {
    return { ok: true, value: str, byteLength: 0, isDataUrl: false };
  }
  return { ok: false, error: 'Invalid snapshot image URL format.' };
}

export async function ensureCameraSnapshotSchema(db) {
  await db.run(
    `CREATE TABLE IF NOT EXISTS user_snapshot_prefs (
      user_sub TEXT PRIMARY KEY,
      opted_in INTEGER NOT NULL DEFAULT 0,
      terms_version TEXT NOT NULL DEFAULT '',
      terms_signed_at TEXT NOT NULL DEFAULT '',
      terms_signature TEXT NOT NULL DEFAULT '',
      terms_signer_address TEXT NOT NULL DEFAULT '',
      auto_mint_count INTEGER NOT NULL DEFAULT 0,
      max_auto_mints INTEGER NOT NULL DEFAULT 10,
      visited_land_at TEXT NOT NULL DEFAULT '',
      visited_parcel_id TEXT NOT NULL DEFAULT '',
      created_art_at TEXT NOT NULL DEFAULT '',
      updated_at TEXT NOT NULL
    )`
  );
  await db.run(
    `CREATE TABLE IF NOT EXISTS camera_snapshots (
      id TEXT PRIMARY KEY,
      user_sub TEXT NOT NULL,
      username TEXT NOT NULL DEFAULT '',
      parcel_id TEXT NOT NULL DEFAULT '',
      land_name TEXT NOT NULL DEFAULT '',
      sculpture_id TEXT NOT NULL DEFAULT '',
      model_name TEXT NOT NULL DEFAULT '',
      target_type TEXT NOT NULL DEFAULT 'land',
      status TEXT NOT NULL DEFAULT 'ready',
      image_url TEXT NOT NULL DEFAULT '',
      thumb_url TEXT NOT NULL DEFAULT '',
      share_url TEXT NOT NULL DEFAULT '',
      lat REAL,
      lng REAL,
      heading REAL,
      sort_order INTEGER NOT NULL DEFAULT 0,
      metadata_json TEXT NOT NULL DEFAULT '{}',
      ipfs_image_cid TEXT NOT NULL DEFAULT '',
      ipfs_metadata_cid TEXT NOT NULL DEFAULT '',
      ipfs_gateway_url TEXT NOT NULL DEFAULT '',
      contract_address TEXT NOT NULL DEFAULT '',
      chain_id INTEGER NOT NULL DEFAULT 46630,
      chain_name TEXT NOT NULL DEFAULT 'Robinhood Chain Testnet',
      token_id TEXT NOT NULL DEFAULT '',
      tx_hash TEXT NOT NULL DEFAULT '',
      simulated_chain INTEGER NOT NULL DEFAULT 1,
      royalty_bps INTEGER NOT NULL DEFAULT 500,
      royalty_receiver TEXT NOT NULL DEFAULT '',
      auto_minted INTEGER NOT NULL DEFAULT 0,
      deleted INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    )`
  );
  await db
    .run(
      `CREATE INDEX IF NOT EXISTS idx_camera_snapshots_public_feed
       ON camera_snapshots (deleted, status, created_at DESC)`
    )
    .catch(() => {});
}

/**
 * Builds the canonical EIP-191 terms opt-in message signed by the user in Notifications.
 */
export function buildSnapshotTermsMessage({
  userSub = '',
  username = '',
  walletAddress = '',
  termsVersion = CAMERA_SNAPSHOT_POLICY.termsVersion
} = {}) {
  const cleanHandle = username ? `@${String(username).replace(/^@+/, '')}` : String(userSub || 'creator');
  return [
    'SPRAY.LAND — Camera Snapshot Mode Opt-In Agreement',
    `Account: ${cleanHandle}`,
    `User ID: ${String(userSub || '')}`,
    walletAddress ? `Wallet: ${walletAddress}` : '',
    `Terms Version: ${termsVersion}`,
    `Collection: ${CAMERA_SNAPSHOT_POLICY.collectionName} (${CAMERA_SNAPSHOT_POLICY.collectionSymbol})`,
    `Auto-Mint Cap: Up to ${CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount} snapshots per account`,
    `Royalties: ${CAMERA_SNAPSHOT_POLICY.royaltySplitLabel}`,
    'By signing, I opt into Camera Snapshot Mode and acknowledge that captured images may be publicly visible and permanently recorded on a public ledger (IPFS and Robinhood Chain).'
  ]
    .filter(Boolean)
    .join('\n');
}

export function buildSnapshotShareUrl({
  origin = 'https://spray.land',
  pathname = '/',
  parcelId = '',
  landName = '',
  sculptureId = ''
} = {}) {
  const cleanOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const cleanPath = String(pathname || '/').startsWith('/') ? pathname : `/${pathname}`;
  const cleanParcel = normalizeParcelId(parcelId);
  // Always link QR codes & shared snapshots directly to the Land from where the image was taken
  if (cleanParcel) {
    return buildParcelShareUrl({
      origin: cleanOrigin,
      pathname: cleanPath,
      parcelId: cleanParcel,
      customName: landName,
      compact: true
    });
  }
  if (sculptureId) {
    return `${cleanOrigin}${cleanPath}?sculpture=${encodeURIComponent(String(sculptureId).trim())}`;
  }
  return cleanOrigin;
}

export function serializeSnapshotRow(row, { publicUrl = 'https://spray.land' } = {}) {
  if (!row) return null;
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const meta = safeJsonObj(row.metadata_json);
  const autoMinted = Boolean(row.auto_minted);
  const cleanParcel = normalizeParcelId(row.parcel_id);
  const landName = row.land_name || 'Land';
  const landUrl = cleanParcel
    ? buildSnapshotShareUrl({
        origin: cleanPublic,
        parcelId: cleanParcel,
        landName
      })
    : '';
  const resolvedShareUrl =
    landUrl ||
    row.share_url ||
    buildSnapshotShareUrl({
      origin: cleanPublic,
      parcelId: cleanParcel,
      landName,
      sculptureId: row.sculpture_id
    });
  return {
    id: row.id,
    userSub: row.user_sub,
    username: row.username || '',
    parcelId: cleanParcel,
    landName,
    landUrl: landUrl || resolvedShareUrl,
    sculptureId: row.sculpture_id || '',
    modelName: row.model_name || '',
    targetType: row.target_type || (row.sculpture_id ? 'model' : 'land'),
    status: row.status || 'ready',
    imageUrl: row.image_url || '',
    thumbUrl: row.thumb_url || row.image_url || '',
    shareUrl: resolvedShareUrl,
    lat: row.lat !== null && row.lat !== undefined && Number.isFinite(Number(row.lat)) ? Number(row.lat) : null,
    lng: row.lng !== null && row.lng !== undefined && Number.isFinite(Number(row.lng)) ? Number(row.lng) : null,
    heading:
      row.heading !== null && row.heading !== undefined && Number.isFinite(Number(row.heading))
        ? Number(row.heading)
        : null,
    sortOrder: Number(row.sort_order || 0),
    metadata: meta,
    nft: {
      autoMinted,
      contractAddress: row.contract_address || '',
      chainId: Number(row.chain_id || 46630),
      chainName: row.chain_name || 'Robinhood Chain Testnet',
      tokenId: String(row.token_id || ''),
      txHash: row.tx_hash || '',
      simulated: Boolean(row.simulated_chain),
      royaltyBps: Number(row.royalty_bps || TRANSACTION_FEES.totalBps),
      royaltyReceiver: row.royalty_receiver || '',
      collectionName: CAMERA_SNAPSHOT_POLICY.collectionName,
      collectionSymbol: CAMERA_SNAPSHOT_POLICY.collectionSymbol,
      royaltySplit: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel,
      metadataUrl: `${cleanPublic}/api/snapshots/${encodeURIComponent(row.id)}/metadata.json`,
      ipfsImageCid: row.ipfs_image_cid || '',
      ipfsMetadataCid: row.ipfs_metadata_cid || '',
      ipfsGatewayUrl: row.ipfs_gateway_url || ''
    },
    createdAt: row.created_at || '',
    updatedAt: row.updated_at || ''
  };
}

/**
 * Builds simple, clean ERC-721 metadata JSON for a minted Camera Snapshot NFT
 * including land name, model name, creator username, and relevant spatial data.
 */
export function buildSnapshotNftMetadata({ snapshot = null, publicUrl = 'https://spray.land' } = /** @type {any} */ ({})) {
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const landName = snapshot?.landName || 'Land';
  const modelName = snapshot?.modelName || '';
  const handle = snapshot?.username
    ? `@${String(snapshot.username).replace(/^@+/, '')}`
    : 'SPRAY.LAND Creator';
  const displayName = modelName
    ? `${modelName} @ ${landName} — SPRAY.LAND Snapshot`
    : `${landName} — SPRAY.LAND Snapshot`;

  const attributes = [
    { trait_type: 'Collection', value: CAMERA_SNAPSHOT_POLICY.collectionName },
    { trait_type: 'Land Name', value: landName },
    ...(modelName ? [{ trait_type: 'Model Name', value: modelName }] : []),
    { trait_type: 'Creator', value: handle },
    ...(snapshot?.parcelId ? [{ trait_type: 'Parcel ID', value: snapshot.parcelId }] : []),
    { trait_type: 'Capture Target', value: snapshot?.targetType === 'model' ? 'Model' : 'Land' },
    { trait_type: 'Royalty Split', value: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel },
    ...(snapshot?.createdAt ? [{ trait_type: 'Captured At', value: snapshot.createdAt }] : []),
    ...(Number.isFinite(Number(snapshot?.lat)) && Number.isFinite(Number(snapshot?.lng))
      ? [
          { trait_type: 'Latitude', value: Number(Number(snapshot.lat).toFixed(6)) },
          { trait_type: 'Longitude', value: Number(Number(snapshot.lng).toFixed(6)) }
        ]
      : [])
  ];

  const image = snapshot?.imageUrl?.startsWith('http')
    ? snapshot.imageUrl
    : snapshot?.imageUrl?.startsWith('/')
    ? `${cleanPublic}${snapshot.imageUrl}`
    : snapshot?.imageUrl || `${cleanPublic}/og-image.png`;

  return {
    name: displayName,
    description: modelName
      ? `AR camera snapshot of "${modelName}" on ${landName}, captured by ${handle} on SPRAY.LAND.`
      : `AR camera snapshot of ${landName}, captured by ${handle} on SPRAY.LAND.`,
    image,
    external_url: snapshot?.shareUrl || cleanPublic,
    collection: {
      name: CAMERA_SNAPSHOT_POLICY.collectionName,
      symbol: CAMERA_SNAPSHOT_POLICY.collectionSymbol,
      contract_uri: `${cleanPublic}/api/contract/snapshots.json`
    },
    properties: {
      landName,
      modelName,
      username: snapshot?.username || '',
      parcelId: snapshot?.parcelId || '',
      sculptureId: snapshot?.sculptureId || '',
      capturedAt: snapshot?.createdAt || '',
      royaltyBps: Number(snapshot?.nft?.royaltyBps || TRANSACTION_FEES.totalBps),
      royaltySplit: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel
    },
    attributes
  };
}

export async function recordSnapshotLandVisit(db, { userSub = '', parcelId = '' } = /** @type {any} */ ({})) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { recorded: false };
  await ensureCameraSnapshotSchema(db);
  const now = new Date().toISOString();
  const cleanParcel = normalizeParcelId(parcelId);
  await db.run(
    `INSERT INTO user_snapshot_prefs (
      user_sub, visited_land_at, visited_parcel_id, updated_at
    ) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_sub) DO UPDATE SET
      visited_land_at = CASE WHEN visited_land_at = '' THEN excluded.visited_land_at ELSE visited_land_at END,
      visited_parcel_id = CASE WHEN excluded.visited_parcel_id != '' THEN excluded.visited_parcel_id ELSE visited_parcel_id END,
      updated_at = excluded.updated_at`,
    [cleanSub, now, cleanParcel, now]
  );
  return { recorded: true, visitedLandAt: now, parcelId: cleanParcel };
}

export async function recordSnapshotArtCreated(db, { userSub = '', parcelId = '' } = /** @type {any} */ ({})) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return { recorded: false };
  await ensureCameraSnapshotSchema(db);
  const now = new Date().toISOString();
  const cleanParcel = normalizeParcelId(parcelId);
  await db.run(
    `INSERT INTO user_snapshot_prefs (
      user_sub, created_art_at, visited_parcel_id, updated_at
    ) VALUES (?, ?, ?, ?)
    ON CONFLICT(user_sub) DO UPDATE SET
      created_art_at = CASE WHEN created_art_at = '' THEN excluded.created_art_at ELSE created_art_at END,
      updated_at = excluded.updated_at`,
    [cleanSub, now, cleanParcel, now]
  );
  return { recorded: true, createdArtAt: now };
}

/**
 * Evaluates full Camera Snapshot Mode eligibility & account quota status.
 * Product rule: DO NOT show this feature at all until the user has BOTH:
 *   1) Visited lands (`hasVisitedLand === true`)
 *   2) Made art on land (`hasMadeArtOnLand === true`)
 */
export async function getSnapshotEligibilityStatus(db, user) {
  const defaultOut = {
    eligible: false,
    hasVisitedLand: false,
    hasMadeArtOnLand: false,
    optedIn: false,
    termsVersion: CAMERA_SNAPSHOT_POLICY.termsVersion,
    termsSignedAt: '',
    termsTitle: CAMERA_SNAPSHOT_POLICY.termsTitle,
    termsSummary: CAMERA_SNAPSHOT_POLICY.termsSummary,
    termsClauses: CAMERA_SNAPSHOT_POLICY.termsClauses,
    canonicalSignMessage: '',
    autoMintCount: 0,
    maxAutoMints: CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount,
    remainingAutoMints: CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount,
    readySnapshotCount: 0,
    pendingSnapshotCount: 0,
    collectionName: CAMERA_SNAPSHOT_POLICY.collectionName,
    collectionSymbol: CAMERA_SNAPSHOT_POLICY.collectionSymbol,
    royaltySplit: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel,
    stillnessHoldMs: CAMERA_SNAPSHOT_POLICY.stillnessHoldMs
  };

  const userSub = String(user?.id || '').trim();
  if (!userSub) return defaultOut;

  await ensureCameraSnapshotSchema(db);

  const [prefs, viewRow, stewardVisitRow, artRow, readyRow, pendingRow, userRow] = await Promise.all([
    db.get('SELECT * FROM user_snapshot_prefs WHERE user_sub = ?', [userSub]).catch(() => null),
    db
      .get('SELECT parcel_id FROM land_view_events WHERE viewer_key = ? LIMIT 1', [`u:${userSub}`])
      .catch(() => null),
    db
      .get('SELECT parcel_id FROM land_steward_state WHERE last_human_interaction_sub = ? LIMIT 1', [
        userSub
      ])
      .catch(() => null),
    db
      .get('SELECT id FROM sculptures WHERE creator_sub = ? AND hidden = 0 LIMIT 1', [userSub])
      .catch(() => null),
    db
      .get(
        "SELECT COUNT(*) AS cnt FROM camera_snapshots WHERE user_sub = ? AND deleted = 0 AND status = 'ready'",
        [userSub]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get(
        "SELECT COUNT(*) AS cnt FROM camera_snapshots WHERE user_sub = ? AND deleted = 0 AND status = 'pending_opt_in'",
        [userSub]
      )
      .catch(() => ({ cnt: 0 })),
    db
      .get('SELECT username, wallet_address, custom_payout_address FROM users WHERE id = ?', [userSub])
      .catch(() => null)
  ]);

  const hasVisitedLand = Boolean(
    String(prefs?.visited_land_at || '').trim() || viewRow?.parcel_id || stewardVisitRow?.parcel_id
  );
  const hasMadeArtOnLand = Boolean(String(prefs?.created_art_at || '').trim() || artRow?.id);
  const eligible = Boolean(hasVisitedLand && hasMadeArtOnLand);

  const maxAutoMints = Math.max(
    1,
    Number(prefs?.max_auto_mints || CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount)
  );
  const autoMintCount = Math.max(0, Number(prefs?.auto_mint_count || 0));
  const remainingAutoMints = Math.max(0, maxAutoMints - autoMintCount);
  const optedIn = Boolean(Number(prefs?.opted_in || 0) !== 0);
  const username = String(userRow?.username || user?.username || '').trim();
  const walletAddress = String(
    userRow?.custom_payout_address ||
      userRow?.wallet_address ||
      user?.payoutAddress ||
      user?.walletAddress ||
      ''
  ).trim();

  return {
    eligible,
    hasVisitedLand,
    hasMadeArtOnLand,
    optedIn,
    termsVersion: String(prefs?.terms_version || CAMERA_SNAPSHOT_POLICY.termsVersion),
    termsSignedAt: String(prefs?.terms_signed_at || ''),
    termsTitle: CAMERA_SNAPSHOT_POLICY.termsTitle,
    termsSummary: CAMERA_SNAPSHOT_POLICY.termsSummary,
    termsClauses: CAMERA_SNAPSHOT_POLICY.termsClauses,
    canonicalSignMessage: buildSnapshotTermsMessage({
      userSub,
      username,
      walletAddress,
      termsVersion: CAMERA_SNAPSHOT_POLICY.termsVersion
    }),
    autoMintCount,
    maxAutoMints,
    remainingAutoMints,
    readySnapshotCount: Number(readyRow?.cnt || 0),
    pendingSnapshotCount: Number(pendingRow?.cnt || 0),
    collectionName: CAMERA_SNAPSHOT_POLICY.collectionName,
    collectionSymbol: CAMERA_SNAPSHOT_POLICY.collectionSymbol,
    royaltySplit: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel,
    stillnessHoldMs: CAMERA_SNAPSHOT_POLICY.stillnessHoldMs
  };
}

async function mintSingleSnapshotNft(
  db,
  {
    row,
    recipientAddress,
    publicUrl = 'https://spray.land',
    chainCfg = /** @type {any} */ ({}),
    mintSnapshotFn = null
  }
) {
  const cleanPublic = String(publicUrl || 'https://spray.land').replace(/\/+$/, '');
  const metadataUri = `${cleanPublic}/api/snapshots/${encodeURIComponent(row.id)}/metadata.json`;
  const parcelBytes32 = ethers.keccak256(
    ethers.toUtf8Bytes(`snapshot-parcel:${row.parcel_id || 'WORLD'}`)
  );
  const sculptureBytes32 = ethers.keccak256(
    ethers.toUtf8Bytes(`snapshot-model:${row.sculpture_id || row.id}`)
  );
  const lat = Number.isFinite(Number(row.lat)) ? Number(row.lat) : 0;
  const lng = Number.isFinite(Number(row.lng)) ? Number(row.lng) : 0;

  let tokenId = '';
  let txHash = '';
  let contractAddress =
    chainCfg?.snapshotContractAddress && ethers.isAddress(chainCfg.snapshotContractAddress)
      ? ethers.getAddress(chainCfg.snapshotContractAddress)
      : DEFAULT_SIMULATED_SNAPSHOT_CONTRACT;
  let simulated = true;
  let royaltyBps = Number(chainCfg?.royaltyBps || TRANSACTION_FEES.totalBps);
  let royaltyReceiver = String(chainCfg?.royaltyReceiver || '');

  if (typeof mintSnapshotFn === 'function') {
    const res = await mintSnapshotFn({
      recipient: recipientAddress,
      metadataUri,
      parcelBytes32,
      sculptureBytes32,
      lat,
      lng
    });
    if (res?.tokenId) {
      tokenId = String(res.tokenId);
      txHash = String(res.txHash || '');
      if (res.contractAddress && ethers.isAddress(res.contractAddress)) {
        contractAddress = ethers.getAddress(res.contractAddress);
      }
      simulated = Boolean(res.simulated);
      if (Number.isFinite(Number(res.royaltyBps))) royaltyBps = Number(res.royaltyBps);
      if (res.royaltyReceiver) royaltyReceiver = String(res.royaltyReceiver);
    }
  }

  const now = new Date().toISOString();
  if (!tokenId) {
    const cntRow = await db
      .get('SELECT COUNT(*) AS c FROM camera_snapshots WHERE auto_minted = 1')
      .catch(() => ({ c: 0 }));
    tokenId = String(Number(cntRow?.c || 0) + 1);
    txHash =
      txHash ||
      ethers.keccak256(
        ethers.toUtf8Bytes(`snapshot-mint:${row.id}:${tokenId}:${recipientAddress}:${now}`)
      );
    simulated = true;
  }

  await db.run(
    `UPDATE camera_snapshots
     SET contract_address = ?,
         chain_id = ?,
         chain_name = ?,
         token_id = ?,
         tx_hash = ?,
         simulated_chain = ?,
         royalty_bps = ?,
         royalty_receiver = ?,
         auto_minted = 1,
         updated_at = ?
     WHERE id = ?`,
    [
      contractAddress,
      Number(chainCfg?.chainId || 46630),
      String(chainCfg?.chainName || 'Robinhood Chain Testnet'),
      tokenId,
      txHash,
      simulated ? 1 : 0,
      royaltyBps,
      royaltyReceiver,
      now,
      row.id
    ]
  );

  await db.run(
    `INSERT INTO user_snapshot_prefs (
      user_sub, auto_mint_count, max_auto_mints, updated_at
    ) VALUES (?, 1, ?, ?)
    ON CONFLICT(user_sub) DO UPDATE SET
      auto_mint_count = auto_mint_count + 1,
      updated_at = excluded.updated_at`,
    [row.user_sub, CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount, now]
  );

  return db.get('SELECT * FROM camera_snapshots WHERE id = ?', [row.id]);
}

async function resolveUserRecipientAndHandle(db, user) {
  const row = await db
    .get('SELECT id, name, username, wallet_address, custom_payout_address FROM users WHERE id = ?', [
      user.id
    ])
    .catch(() => null);
  const handle = String(row?.username || user?.username || '').trim();
  const displayHandle =
    handle ||
    resolvePublicUserHandle(row || user, { fallback: 'creator', includeAt: false }).replace(/^@+/, '');
  const rawWallet =
    row?.custom_payout_address ||
    row?.wallet_address ||
    user?.payoutAddress ||
    user?.walletAddress ||
    '';
  const walletAddress =
    rawWallet && ethers.isAddress(rawWallet)
      ? ethers.getAddress(rawWallet)
      : '0x000000000000000000000000000000000000dEaD';
  return { username: displayHandle, walletAddress };
}

/**
 * Captures & stores a high-quality Camera Snapshot.
 * - Strictly requires user eligibility (visited lands + made art on land).
 * - First capture before opt-in stores as `pending_opt_in` (not minted/public yet) and creates
 *   Notification #1 prompting the user to sign terms & opt in.
 * - Opted-in captures save directly to the user's profile, auto-mint up to 10 NFTs per account
 *   into the separate `SPRAY.LAND Camera Snapshots` collection, and emit Notification #2 ("ready").
 */
export async function createCameraSnapshot(
  db,
  {
    user,
    imageDataUrl = '',
    thumbDataUrl = '',
    parcelId = '',
    landName = '',
    sculptureId = '',
    modelName = '',
    targetType = '',
    lat = null,
    lng = null,
    heading = null,
    publicUrl = 'https://spray.land',
    chainCfg = /** @type {any} */ ({}),
    offloadImageFn = null,
    mintSnapshotFn = null
  } = /** @type {any} */ ({})
) {
  if (!user?.id) {
    throw makeError('Authentication required to save camera snapshots.', 401);
  }

  const eligibility = await getSnapshotEligibilityStatus(db, user);
  if (!eligibility.eligible) {
    throw makeError(
      'Camera Snapshot Mode unlocks after you visit a Land and create art on a Land.',
      403,
      {
        code: 'SNAPSHOT_NOT_ELIGIBLE',
        hasVisitedLand: eligibility.hasVisitedLand,
        hasMadeArtOnLand: eligibility.hasMadeArtOnLand
      }
    );
  }

  const imgCheck = validateSnapshotImagePayload(imageDataUrl);
  if (!imgCheck.ok) {
    throw makeError(imgCheck.error, 400);
  }
  const thumbCheck = validateSnapshotImagePayload(thumbDataUrl, {
    maxBytes: 600_000,
    allowEmpty: true
  });
  if (!thumbCheck.ok) {
    throw makeError(thumbCheck.error, 400);
  }

  let cleanParcel = normalizeParcelId(parcelId);
  const cleanSculptureId = sanitizeShortText(sculptureId, 80);

  // Enrich parcelId, land & model names from DB when not explicitly provided
  let resolvedLandName = sanitizeShortText(landName, 64);
  let resolvedModelName = sanitizeShortText(modelName, 64);

  if (cleanSculptureId && (!resolvedModelName || !resolvedLandName || !cleanParcel)) {
    const scRow = await db
      .get(
        `SELECT s.title, s.parcel_id, s.place_name, COALESCE(pc.custom_name, '') AS custom_name
         FROM sculptures s
         LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
         WHERE s.id = ? LIMIT 1`,
        [cleanSculptureId]
      )
      .catch(() => null);
    if (scRow) {
      if (!cleanParcel && scRow.parcel_id) {
        cleanParcel = normalizeParcelId(scRow.parcel_id);
      }
      if (!resolvedModelName && scRow.title) resolvedModelName = sanitizeShortText(scRow.title, 64);
      if (!resolvedLandName) {
        resolvedLandName = resolveLandDisplayName({
          customName: scRow.custom_name || '',
          firstSculptureTitle: scRow.title || '',
          placeName: scRow.place_name || ''
        });
      }
    }
  }
  if (cleanParcel && !resolvedLandName) {
    const pRow = await db
      .get('SELECT custom_name FROM parcel_curations WHERE parcel_id = ? LIMIT 1', [cleanParcel])
      .catch(() => null);
    resolvedLandName = resolveLandDisplayName(
      { customName: pRow?.custom_name || '' },
      { defaultName: 'Land' }
    );
  }
  if (!resolvedLandName) resolvedLandName = 'Land';

  const resolvedTargetType =
    targetType === 'model' || (targetType !== 'land' && Boolean(cleanSculptureId || resolvedModelName))
      ? 'model'
      : 'land';

  const { username, walletAddress } = await resolveUserRecipientAndHandle(db, user);
  const snapshotId = globalThis.crypto.randomUUID();
  const now = new Date().toISOString();

  let storedImageUrl = imgCheck.value;
  let storedThumbUrl = thumbCheck.value || '';

  if (typeof offloadImageFn === 'function') {
    if (imgCheck.isDataUrl) {
      const offImg = await offloadImageFn({
        dataUrl: imgCheck.value,
        prefix: 'camera-shots',
        id: `snap-${snapshotId}`,
        maxBytes: CAMERA_SNAPSHOT_POLICY.maxSnapshotImageBytes
      }).catch(() => null);
      if (offImg?.offloaded && offImg.url) storedImageUrl = offImg.url;
    }
    if (thumbCheck.isDataUrl && thumbCheck.value) {
      const offThumb = await offloadImageFn({
        dataUrl: thumbCheck.value,
        prefix: 'camera-shots',
        id: `thumb-${snapshotId}`,
        maxBytes: 600_000
      }).catch(() => null);
      if (offThumb?.offloaded && offThumb.url) storedThumbUrl = offThumb.url;
    }
  }
  if (!storedThumbUrl) storedThumbUrl = storedImageUrl;

  const shareUrl = buildSnapshotShareUrl({
    origin: publicUrl,
    parcelId: cleanParcel,
    landName: resolvedLandName,
    sculptureId: cleanSculptureId
  });

  const latNum = lat !== null && lat !== undefined && Number.isFinite(Number(lat)) ? Number(lat) : null;
  const lngNum = lng !== null && lng !== undefined && Number.isFinite(Number(lng)) ? Number(lng) : null;
  const headingNum =
    heading !== null && heading !== undefined && Number.isFinite(Number(heading)) ? Number(heading) : null;

  const metadataObj = {
    landName: resolvedLandName,
    modelName: resolvedModelName,
    username,
    parcelId: cleanParcel,
    sculptureId: cleanSculptureId,
    targetType: resolvedTargetType,
    capturedAt: now,
    collectionName: CAMERA_SNAPSHOT_POLICY.collectionName,
    collectionSymbol: CAMERA_SNAPSHOT_POLICY.collectionSymbol,
    royaltySplit: CAMERA_SNAPSHOT_POLICY.royaltySplitLabel,
    ...(latNum !== null ? { lat: Number(latNum.toFixed(6)) } : {}),
    ...(lngNum !== null ? { lng: Number(lngNum.toFixed(6)) } : {})
  };

  const isOptedIn = eligibility.optedIn;
  const initialStatus = isOptedIn ? 'ready' : 'pending_opt_in';

  // Keep newly captured ready snapshots at the front (sort_order = 0) by bumping existing orders
  if (isOptedIn) {
    await db
      .run(
        "UPDATE camera_snapshots SET sort_order = sort_order + 1 WHERE user_sub = ? AND deleted = 0 AND status = 'ready'",
        [user.id]
      )
      .catch(() => {});
  }

  await db.run(
    `INSERT INTO camera_snapshots (
      id, user_sub, username, parcel_id, land_name, sculpture_id, model_name,
      target_type, status, image_url, thumb_url, share_url,
      lat, lng, heading, sort_order, metadata_json,
      chain_id, chain_name, royalty_bps, royalty_receiver,
      auto_minted, deleted, created_at, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, 0, 0, ?, ?)`,
    [
      snapshotId,
      user.id,
      username,
      cleanParcel,
      resolvedLandName,
      cleanSculptureId,
      resolvedModelName,
      resolvedTargetType,
      initialStatus,
      storedImageUrl,
      storedThumbUrl,
      shareUrl,
      latNum,
      lngNum,
      headingNum,
      JSON.stringify(metadataObj),
      Number(chainCfg?.chainId || 46630),
      String(chainCfg?.chainName || 'Robinhood Chain Testnet'),
      Number(chainCfg?.royaltyBps || TRANSACTION_FEES.totalBps),
      String(chainCfg?.royaltyReceiver || ''),
      now,
      now
    ]
  );

  let savedRow = await db.get('SELECT * FROM camera_snapshots WHERE id = ?', [snapshotId]);

  if (cleanParcel && user?.id) {
    await notifyLandSnapshotCaptured(db, {
      parcelId: cleanParcel,
      sculptureId: cleanSculptureId,
      snapshotId,
      actorSub: user.id,
      actorName: username ? `@${username}` : ''
    }).catch(() => null);
  }

  if (!isOptedIn) {
    const serialized = serializeSnapshotRow(savedRow, { publicUrl });
    const notification = await notifySnapshotOptInRequired(db, {
      userSub: user.id,
      snapshot: serialized,
      termsVersion: CAMERA_SNAPSHOT_POLICY.termsVersion,
      termsTitle: CAMERA_SNAPSHOT_POLICY.termsTitle,
      termsSummary: CAMERA_SNAPSHOT_POLICY.termsSummary,
      termsClauses: CAMERA_SNAPSHOT_POLICY.termsClauses,
      canonicalMessage: eligibility.canonicalSignMessage
    });
    const nextStatus = await getSnapshotEligibilityStatus(db, user);
    return {
      status: 'pending_opt_in',
      requiresOptIn: true,
      snapshot: serialized,
      notification,
      snapshotStatus: nextStatus
    };
  }

  // Already opted in: auto-mint if under the 10-per-account cap
  if (eligibility.remainingAutoMints > 0) {
    savedRow = await mintSingleSnapshotNft(db, {
      row: savedRow,
      recipientAddress: walletAddress,
      publicUrl,
      chainCfg,
      mintSnapshotFn
    });
  }

  const serialized = serializeSnapshotRow(savedRow, { publicUrl });
  const notification = await notifySnapshotReady(db, {
    userSub: user.id,
    snapshot: serialized
  });
  const nextStatus = await getSnapshotEligibilityStatus(db, user);

  return {
    status: 'ready',
    requiresOptIn: false,
    snapshot: serialized,
    notification,
    snapshotStatus: nextStatus
  };
}

/**
 * Signs the Camera Snapshot Mode public-ledger terms (triggered inside Notifications),
 * marks the account opted in, finalizes + auto-mints any pending snapshot(s) (up to 10/account),
 * and emits the second "Your SPRAY.LAND screenshot is ready!" notification.
 */
export async function optInAndSignSnapshotTerms(
  db,
  {
    user,
    signature = '',
    signerAddress = '',
    signWithEmbeddedWalletFn = null,
    publicUrl = 'https://spray.land',
    chainCfg = /** @type {any} */ ({}),
    mintSnapshotFn = null
  } = /** @type {any} */ ({})
) {
  if (!user?.id) {
    throw makeError('Authentication required.', 401);
  }
  const statusBefore = await getSnapshotEligibilityStatus(db, user);
  if (!statusBefore.eligible) {
    throw makeError(
      'Visit a Land and create art on a Land before opting into Camera Snapshot Mode.',
      403,
      { code: 'SNAPSHOT_NOT_ELIGIBLE' }
    );
  }

  const { username, walletAddress } = await resolveUserRecipientAndHandle(db, user);
  const canonicalMessage = buildSnapshotTermsMessage({
    userSub: user.id,
    username,
    walletAddress,
    termsVersion: CAMERA_SNAPSHOT_POLICY.termsVersion
  });

  let finalSignature = String(signature || '').trim();
  let finalSigner = signerAddress && ethers.isAddress(signerAddress)
    ? ethers.getAddress(signerAddress)
    : walletAddress;

  if (finalSignature) {
    try {
      const recovered = ethers.getAddress(ethers.verifyMessage(canonicalMessage, finalSignature));
      finalSigner = recovered;
    } catch {
      throw makeError('Invalid terms signature. Please sign again.', 400);
    }
  } else if (typeof signWithEmbeddedWalletFn === 'function') {
    const signed = await signWithEmbeddedWalletFn(canonicalMessage);
    finalSignature = String(signed?.signature || signed || '').trim();
    if (signed?.address && ethers.isAddress(signed.address)) {
      finalSigner = ethers.getAddress(signed.address);
    }
  } else {
    // Deterministic server attestation fallback when embedded signer is unavailable in minimal mocks
    finalSignature = ethers.keccak256(
      ethers.toUtf8Bytes(`snapshot-terms-consent:${user.id}:${finalSigner}:${canonicalMessage}`)
    );
  }

  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO user_snapshot_prefs (
      user_sub, opted_in, terms_version, terms_signed_at,
      terms_signature, terms_signer_address, max_auto_mints, updated_at
    ) VALUES (?, 1, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(user_sub) DO UPDATE SET
      opted_in = 1,
      terms_version = excluded.terms_version,
      terms_signed_at = excluded.terms_signed_at,
      terms_signature = excluded.terms_signature,
      terms_signer_address = excluded.terms_signer_address,
      updated_at = excluded.updated_at`,
    [
      user.id,
      CAMERA_SNAPSHOT_POLICY.termsVersion,
      now,
      finalSignature,
      finalSigner,
      CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount,
      now
    ]
  );

  // Mark opt-in prompt notifications as read
  await db
    .run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE user_sub = ?
         AND action_type = 'sign_snapshot_terms'
         AND (read_at IS NULL OR read_at = '')`,
      [now, user.id]
    )
    .catch(() => {});

  // Finalize and auto-mint all pending snapshots (up to remaining quota)
  const pendingRows = await db
    .all(
      `SELECT * FROM camera_snapshots
       WHERE user_sub = ? AND deleted = 0 AND status = 'pending_opt_in'
       ORDER BY created_at ASC`,
      [user.id]
    )
    .catch(() => []);

  let remainingMints = statusBefore.remainingAutoMints;
  const finalized = [];
  let readyNotification = null;

  for (const row of pendingRows || []) {
    await db
      .run(
        "UPDATE camera_snapshots SET sort_order = sort_order + 1 WHERE user_sub = ? AND deleted = 0 AND status = 'ready'",
        [user.id]
      )
      .catch(() => {});
    await db.run(
      `UPDATE camera_snapshots
       SET status = 'ready', sort_order = 0, updated_at = ?
       WHERE id = ?`,
      [now, row.id]
    );
    let updatedRow = await db.get('SELECT * FROM camera_snapshots WHERE id = ?', [row.id]);
    if (remainingMints > 0 && !updatedRow.auto_minted) {
      updatedRow = await mintSingleSnapshotNft(db, {
        row: updatedRow,
        recipientAddress: walletAddress,
        publicUrl,
        chainCfg,
        mintSnapshotFn
      });
      remainingMints -= 1;
    }
    const serialized = serializeSnapshotRow(updatedRow, { publicUrl });
    finalized.push(serialized);
    readyNotification = await notifySnapshotReady(db, {
      userSub: user.id,
      snapshot: serialized
    });
  }

  const nextStatus = await getSnapshotEligibilityStatus(db, user);
  const primarySnapshot = finalized.length > 0 ? finalized[finalized.length - 1] : null;

  return {
    optedIn: true,
    termsVersion: CAMERA_SNAPSHOT_POLICY.termsVersion,
    termsSignedAt: now,
    termsSignerAddress: finalSigner,
    finalizedSnapshots: finalized,
    primarySnapshot,
    notification: readyNotification,
    snapshotStatus: nextStatus
  };
}

export async function declinePendingSnapshots(db, { user } = /** @type {any} */ ({})) {
  if (!user?.id) {
    throw makeError('Authentication required.', 401);
  }
  await ensureCameraSnapshotSchema(db);
  const now = new Date().toISOString();
  const res = await db
    .run(
      `UPDATE camera_snapshots
       SET deleted = 1, status = 'deleted', updated_at = ?
       WHERE user_sub = ? AND status = 'pending_opt_in' AND deleted = 0`,
      [now, user.id]
    )
    .catch(() => ({ changes: 0 }));
  await db
    .run(
      `UPDATE user_notifications
       SET read_at = ?
       WHERE user_sub = ?
         AND action_type = 'sign_snapshot_terms'
         AND (read_at IS NULL OR read_at = '')`,
      [now, user.id]
    )
    .catch(() => {});
  const snapshotStatus = await getSnapshotEligibilityStatus(db, user);
  return {
    declined: true,
    removedCount: Number(res?.changes || 0),
    snapshotStatus
  };
}

export async function listUserSnapshots(
  db,
  { userSub, includePending = false, publicUrl = 'https://spray.land', limit = 50 } = /** @type {any} */ ({})
) {
  const cleanSub = String(userSub || '').trim();
  if (!cleanSub) return [];
  await ensureCameraSnapshotSchema(db);
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 50));
  const statusClause = includePending
    ? "status IN ('ready', 'pending_opt_in')"
    : "status = 'ready'";
  const rows = await db
    .all(
      `SELECT * FROM camera_snapshots
       WHERE user_sub = ? AND deleted = 0 AND ${statusClause}
       ORDER BY sort_order ASC, created_at DESC
       LIMIT ?`,
      [cleanSub, safeLimit]
    )
    .catch(() => []);
  return (rows || []).map((r) => serializeSnapshotRow(r, { publicUrl }));
}

/**
 * Lists finalized (`status = 'ready'`, opted-in, non-deleted) public Camera Snapshots across
 * creators whose profile is public, newest first, for the masonry Gallery feed.
 * Never returns pending_opt_in snapshots, deleted items, private-profile owners, emails, or wallets.
 */
export async function listPublicSnapshots(
  db,
  { publicUrl = 'https://spray.land', limit = 60, offset = 0, parcelId = '' } = /** @type {any} */ ({})
) {
  await ensureCameraSnapshotSchema(db);
  const safeLimit = Math.max(1, Math.min(120, Number(limit) || 60));
  const safeOffset = Math.max(0, Number(offset) || 0);
  const cleanParcel = normalizeParcelId(parcelId);
  const parcelClause = cleanParcel ? 'AND UPPER(s.parcel_id) = ?' : '';
  const filterParams = cleanParcel ? [cleanParcel] : [];

  let rows = [];
  let countRow = null;
  try {
    [rows, countRow] = await Promise.all([
      db.all(
        `SELECT s.*,
                u.username AS owner_username,
                u.avatar_image AS owner_avatar_image,
                pc.custom_name AS live_land_name
         FROM camera_snapshots s
         LEFT JOIN users u ON u.id = s.user_sub
         LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
         WHERE s.deleted = 0
           AND s.status = 'ready'
           AND (COALESCE(s.thumb_url, '') != '' OR COALESCE(s.image_url, '') != '')
           AND (u.id IS NULL OR u.profile_public IS NULL OR u.profile_public != 0)
           ${parcelClause}
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT ? OFFSET ?`,
        [...filterParams, safeLimit, safeOffset]
      ),
      db.get(
        `SELECT COUNT(*) AS cnt
         FROM camera_snapshots s
         LEFT JOIN users u ON u.id = s.user_sub
         WHERE s.deleted = 0
           AND s.status = 'ready'
           AND (COALESCE(s.thumb_url, '') != '' OR COALESCE(s.image_url, '') != '')
           AND (u.id IS NULL OR u.profile_public IS NULL OR u.profile_public != 0)
           ${parcelClause}`,
        filterParams
      )
    ]);
  } catch (err) {
    if (!/no such (table|column)/i.test(String(err?.message || ''))) throw err;
    [rows, countRow] = await Promise.all([
      db.all(
        `SELECT s.*
         FROM camera_snapshots s
         WHERE s.deleted = 0
           AND s.status = 'ready'
           AND (COALESCE(s.thumb_url, '') != '' OR COALESCE(s.image_url, '') != '')
           ${parcelClause}
         ORDER BY s.created_at DESC, s.id DESC
         LIMIT ? OFFSET ?`,
        [...filterParams, safeLimit, safeOffset]
      ),
      db.get(
        `SELECT COUNT(*) AS cnt
         FROM camera_snapshots s
         WHERE s.deleted = 0
           AND s.status = 'ready'
           AND (COALESCE(s.thumb_url, '') != '' OR COALESCE(s.image_url, '') != '')
           ${parcelClause}`,
        filterParams
      )
    ]);
  }

  const snapshots = (rows || []).map((row) => {
    const rawHandle = String(row.owner_username || row.username || '').trim();
    const safeUsername =
      rawHandle && !rawHandle.includes('@')
        ? rawHandle
        : resolvePublicUserHandle({ username: rawHandle }, { fallback: 'creator', includeAt: false }).replace(
            /^@+/,
            ''
          );
    const liveLandName = resolveLandDisplayName(
      {
        customName: row.live_land_name || '',
        placeName: row.land_name || '',
        firstSculptureTitle: row.model_name || ''
      },
      { defaultName: 'Land' }
    );
    const serialized = serializeSnapshotRow(
      {
        ...row,
        username: safeUsername,
        land_name: liveLandName
      },
      { publicUrl }
    );
    return {
      ...serialized,
      avatarImage: String(row.owner_avatar_image || '')
    };
  });

  const total = Math.max(safeOffset + snapshots.length, Number(countRow?.cnt || 0));
  const nextOffset = safeOffset + snapshots.length;
  return {
    snapshots,
    total,
    hasMore: nextOffset < total,
    nextOffset
  };
}

export async function getSnapshotById(
  db,
  { snapshotId, viewerUserId = '', publicUrl = 'https://spray.land' } = /** @type {any} */ ({})
) {
  const cleanId = String(snapshotId || '').trim();
  if (!cleanId) throw makeError('Snapshot ID is required.', 400);
  await ensureCameraSnapshotSchema(db);
  const row = await db
    .get('SELECT * FROM camera_snapshots WHERE id = ? AND deleted = 0 LIMIT 1', [cleanId])
    .catch(() => null);
  if (!row) throw makeError('Snapshot not found.', 404);

  const isOwner = Boolean(viewerUserId && String(viewerUserId) === String(row.user_sub));
  if (!isOwner) {
    if (row.status !== 'ready') {
      throw makeError('Snapshot is not publicly available.', 404);
    }
    const ownerRow = await db
      .get('SELECT profile_public FROM users WHERE id = ? LIMIT 1', [row.user_sub])
      .catch(() => null);
    if (ownerRow && ownerRow.profile_public !== undefined && Number(ownerRow.profile_public) === 0) {
      throw makeError('Snapshot belongs to a private profile.', 403);
    }
  }
  return serializeSnapshotRow(row, { publicUrl });
}

export async function reorderUserSnapshots(
  db,
  { user, orderedIds = [], publicUrl = 'https://spray.land' } = /** @type {any} */ ({})
) {
  if (!user?.id) throw makeError('Authentication required.', 401);
  if (!Array.isArray(orderedIds) || orderedIds.length === 0) {
    throw makeError('orderedIds array is required.', 400);
  }
  await ensureCameraSnapshotSchema(db);

  const existing = await db
    .all(
      `SELECT id FROM camera_snapshots
       WHERE user_sub = ? AND deleted = 0 AND status = 'ready'
       ORDER BY sort_order ASC, created_at DESC`,
      [user.id]
    )
    .catch(() => []);
  const ownedIds = new Set((existing || []).map((r) => r.id));

  const finalOrder = [];
  const seen = new Set();
  for (const rawId of orderedIds) {
    const clean = String(rawId || '').trim();
    if (clean && ownedIds.has(clean) && !seen.has(clean)) {
      seen.add(clean);
      finalOrder.push(clean);
    }
  }
  for (const row of existing || []) {
    if (!seen.has(row.id)) {
      seen.add(row.id);
      finalOrder.push(row.id);
    }
  }

  const now = new Date().toISOString();
  for (let i = 0; i < finalOrder.length; i += 1) {
    await db.run(
      'UPDATE camera_snapshots SET sort_order = ?, updated_at = ? WHERE id = ? AND user_sub = ?',
      [i, now, finalOrder[i], user.id]
    );
  }

  const snapshots = await listUserSnapshots(db, { userSub: user.id, publicUrl });
  return { reordered: true, snapshots };
}

export async function deleteUserSnapshot(
  db,
  { user, snapshotId, publicUrl = 'https://spray.land' } = /** @type {any} */ ({})
) {
  if (!user?.id) throw makeError('Authentication required.', 401);
  const cleanId = String(snapshotId || '').trim();
  if (!cleanId) throw makeError('Snapshot ID is required.', 400);
  await ensureCameraSnapshotSchema(db);

  const row = await db
    .get('SELECT * FROM camera_snapshots WHERE id = ? AND deleted = 0 LIMIT 1', [cleanId])
    .catch(() => null);
  if (!row) throw makeError('Snapshot not found.', 404);
  if (String(row.user_sub) !== String(user.id) && !user.is_admin && !user.isAdmin) {
    throw makeError('You can only delete your own camera snapshots.', 403);
  }

  const now = new Date().toISOString();
  await db.run(
    "UPDATE camera_snapshots SET deleted = 1, status = 'deleted', updated_at = ? WHERE id = ?",
    [now, cleanId]
  );

  // Re-compact sort_order for remaining ready snapshots
  const remaining = await db
    .all(
      `SELECT id FROM camera_snapshots
       WHERE user_sub = ? AND deleted = 0 AND status = 'ready'
       ORDER BY sort_order ASC, created_at DESC`,
      [row.user_sub]
    )
    .catch(() => []);
  for (let i = 0; i < (remaining || []).length; i += 1) {
    await db.run('UPDATE camera_snapshots SET sort_order = ? WHERE id = ?', [i, remaining[i].id]);
  }

  const snapshots = await listUserSnapshots(db, { userSub: row.user_sub, publicUrl });
  const snapshotStatus = await getSnapshotEligibilityStatus(db, user);
  return { deleted: true, deletedId: cleanId, snapshots, snapshotStatus };
}
