import { ethers } from 'ethers';
import { POLICY } from '../constants.mjs';
import { resolveLandDisplayName } from '../landVolume.mjs';
import { sanitizeAndValidateText } from '../textGuard.mjs';
import { resolveAuthorHandleForStorage } from '../userDisplay.mjs';
import { buildSculptureSelectSql } from '../sculpture.mjs';
import { decodeGeohashBounds } from '../../server/services/pol.mjs';

export class McpServiceError extends Error {
  constructor(message, statusCode = 400, extra = {}) {
    super(message);
    this.statusCode = statusCode;
    this.extra = extra;
  }
}

export function resolvePreferredOwnerWallet(user) {
  if (user?.custom_payout_address && ethers.isAddress(user.custom_payout_address)) {
    return ethers.getAddress(user.custom_payout_address);
  }
  if (user?.wallet_address && ethers.isAddress(user.wallet_address)) {
    return ethers.getAddress(user.wallet_address);
  }
  return '';
}

export function resolveUserWalletAddresses(user) {
  const out = [];
  for (const raw of [user?.wallet_address, user?.custom_payout_address]) {
    if (raw && ethers.isAddress(raw)) {
      const addr = ethers.getAddress(raw).toLowerCase();
      if (!out.includes(addr)) out.push(addr);
    }
  }
  return out;
}

export function hashPayloadCanonical(obj) {
  const json = JSON.stringify(obj || {});
  return ethers.keccak256(ethers.toUtf8Bytes(json));
}

export function normalizeParcelId(raw) {
  return String(raw || '').trim().toUpperCase();
}

/**
 * Matches SQLite / Cloudflare D1 missing-column errors across SELECT/UPDATE
 * (`no such column: <col>`) and INSERT (`table <tbl> has no column named <col>`).
 *
 * @param {any} err
 * @param {string} [columnName]
 * @returns {boolean}
 */
export function isMissingColumnError(err, columnName = '') {
  const msg = String(err?.message || err || '');
  if (!/(?:no such column|has no column named)/i.test(msg)) return false;
  const col = String(columnName || '').trim();
  if (!col) return true;
  const escaped = col.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:no such column|has no column named)[^\\n]*\\b${escaped}\\b`, 'i').test(msg);
}

/**
 * Normalizes affected-row counts across Node SQLite (`res.changes`) and
 * Cloudflare D1 (`res.meta.changes`). Returns `null` if a test stub returns void.
 *
 * @param {any} res
 * @returns {number | null}
 */
export function getDbRunChanges(res) {
  if (!res || typeof res !== 'object') return null;
  if (typeof res.changes === 'number') return res.changes;
  if (typeof res.meta?.changes === 'number') return res.meta.changes;
  return null;
}

export function validateEditableTitleAndDescription({ title, description }) {
  const errors = [];
  let policyViolation = false;
  const titleCheck = sanitizeAndValidateText(title, {
    fieldLabel: 'Title',
    minLen: POLICY.titleMin,
    maxLen: POLICY.titleMax,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
  if (!titleCheck.ok) {
    errors.push(titleCheck.error);
    if (titleCheck.policyViolation) policyViolation = true;
  }

  const descCheck = sanitizeAndValidateText(description, {
    fieldLabel: 'Description',
    minLen: POLICY.descriptionMin,
    maxLen: POLICY.descriptionMax,
    maxWords: POLICY.descriptionMaxWords,
    singleLine: false,
    allowEmpty: false,
    allowUrls: false
  });
  if (!descCheck.ok) {
    errors.push(descCheck.error);
    if (descCheck.policyViolation) policyViolation = true;
  }

  if (errors.length > 0) {
    throw new McpServiceError(errors[0], 400, { errors, policyViolation });
  }
  return { title: titleCheck.value, description: descCheck.value };
}

export async function isUserLandOwner(db, { parcelId, user = null, signerAddress = '' }) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) return false;

  const allowed = new Set(resolveUserWalletAddresses(user));
  if (signerAddress && ethers.isAddress(signerAddress)) {
    allowed.add(ethers.getAddress(signerAddress).toLowerCase());
  }
  const userId = user?.id ? String(user.id) : '';
  if (!userId && allowed.size === 0) return false;

  // Canonical ERC-721 Land Deed NFT holder takes precedence over legacy claimant records
  const deedRow = await db
    .get('SELECT owner_sub, owner_address FROM land_deed_nfts WHERE parcel_id = ?', [cleanParcelId])
    .catch(() => null);
  if (deedRow && (deedRow.owner_sub || deedRow.owner_address)) {
    if (userId && deedRow.owner_sub && deedRow.owner_sub === userId) return true;
    if (deedRow.owner_address && allowed.has(String(deedRow.owner_address).toLowerCase())) {
      return true;
    }
    return false;
  }

  const stewardRow = await db
    .get('SELECT steward_sub, steward_address FROM land_steward_state WHERE parcel_id = ?', [
      cleanParcelId
    ])
    .catch(() => null);
  const hasExplicitSteward = Boolean(stewardRow?.steward_sub || stewardRow?.steward_address);
  if (hasExplicitSteward) {
    if (userId && stewardRow.steward_sub === userId) return true;
    if (stewardRow.steward_address && allowed.has(String(stewardRow.steward_address).toLowerCase())) {
      return true;
    }
  }

  const parcelRow = await db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId]);
  const hasExplicitClaimant = Boolean(
    parcelRow?.first_claimant_sub || parcelRow?.first_claimant_address
  );
  if (hasExplicitClaimant) {
    if (userId && parcelRow.first_claimant_sub === userId) return true;
    if (
      parcelRow.first_claimant_address &&
      allowed.has(String(parcelRow.first_claimant_address).toLowerCase())
    ) {
      return true;
    }
  }

  // If an explicit land holder is recorded in land_steward_state or land_parcels,
  // never grant land-owner rights to a guest artist who placed a sculpture on it.
  if (hasExplicitSteward || hasExplicitClaimant) {
    return false;
  }

  const firstVisible = await db.get(
    'SELECT recipient_address, creator_sub FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
    [cleanParcelId]
  );
  if (firstVisible) {
    if (
      firstVisible.recipient_address &&
      allowed.has(String(firstVisible.recipient_address).toLowerCase())
    ) {
      return true;
    }
  } else if (
    parcelRow?.latest_claimant_address &&
    allowed.has(String(parcelRow.latest_claimant_address).toLowerCase())
  ) {
    return true;
  }

  return false;
}

export async function checkSculptureOwnership(
  db,
  { sculptureId, user = null, signerAddress = '', allowHidden = false }
) {
  const row = await db.get('SELECT * FROM sculptures WHERE id = ?', [String(sculptureId || '')]);
  if (!row || (!allowHidden && row.hidden)) {
    throw new McpServiceError('Sculpture not found.', 404);
  }
  const allowed = new Set(resolveUserWalletAddresses(user));
  if (signerAddress && ethers.isAddress(signerAddress)) {
    allowed.add(ethers.getAddress(signerAddress).toLowerCase());
  }
  const currentOwner = String(row.recipient_address || '').toLowerCase();
  if (!currentOwner || !allowed.has(currentOwner)) {
    throw new McpServiceError(
      `Only the property owner (${row.recipient_address}) can edit this sculpture.`,
      403
    );
  }
  return row;
}

export async function checkSculptureOrLandOwnership(
  db,
  { sculptureId, user = null, signerAddress = '', allowHidden = false }
) {
  const row = await db.get('SELECT * FROM sculptures WHERE id = ?', [String(sculptureId || '')]);
  if (!row || (!allowHidden && row.hidden)) {
    throw new McpServiceError('Sculpture not found.', 404);
  }
  const allowed = new Set(resolveUserWalletAddresses(user));
  if (signerAddress && ethers.isAddress(signerAddress)) {
    allowed.add(ethers.getAddress(signerAddress).toLowerCase());
  }
  const currentOwner = String(row.recipient_address || '').toLowerCase();
  if (currentOwner && allowed.has(currentOwner)) {
    return { row, role: 'owner', ownerAddress: row.recipient_address };
  }
  const isAutonomousAgent =
    user?.actorType === 'agent' || String(user?.id || '').startsWith('agent:');
  if (!isAutonomousAgent && (await isUserLandOwner(db, { parcelId: row.parcel_id, user, signerAddress }))) {
    return {
      row,
      role: 'land-owner',
      ownerAddress: resolvePreferredOwnerWallet(user) || signerAddress || row.recipient_address
    };
  }
  throw new McpServiceError(
    `Only the sculpture owner (${row.recipient_address}) or the human Virtual Land owner (${row.parcel_id}) can manage this sculpture.`,
    403
  );
}

export async function checkParcelOwnership(db, { parcelId, user = null, signerAddress = '' }) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) {
    throw new McpServiceError('Virtual Land parcelId is required.', 400);
  }
  const parcelRow = await db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId]);
  const visibleRows = await db.all(
    'SELECT * FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC',
    [cleanParcelId]
  );

  if (!parcelRow && (!visibleRows || visibleRows.length === 0)) {
    throw new McpServiceError(
      `Virtual Land parcel ${cleanParcelId} was not found. Publish a sculpture here first to claim it.`,
      404
    );
  }

  const ownsParcelDirect = await isUserLandOwner(db, {
    parcelId: cleanParcelId,
    user,
    signerAddress
  });

  if (!ownsParcelDirect) {
    throw new McpServiceError(
      `You do not hold property ownership on Virtual Land ${cleanParcelId}.`,
      403
    );
  }

  const geohash =
    parcelRow?.geohash ||
    visibleRows[0]?.geohash ||
    cleanParcelId.replace(/^GLAND-/, '').toLowerCase();
  const bounds = decodeGeohashBounds(geohash);

  return {
    parcelId: cleanParcelId,
    geohash,
    bounds,
    parcelRow: parcelRow || {
      parcel_id: cleanParcelId,
      geohash,
      center_lat: bounds.center[0],
      center_lng: bounds.center[1],
      first_claimant_sub: user?.id || visibleRows[0]?.creator_sub || '',
      first_claimant_address: visibleRows[0]?.recipient_address || '',
      latest_claimant_address: visibleRows[0]?.recipient_address || ''
    },
    visibleRows: visibleRows || []
  };
}

/**
 * Resolves placement access on ANY minted Virtual Land parcel for an authenticated user/agent:
 *  - Frozen lands block all new placements (403).
 *  - Land owners ('owner_direct') and explicitly added Contributors ('contributor_direct') can place directly.
 *  - On open lands where `require_approval` is OFF (default), anyone can place directly ('guest_direct')
 *    with NFT ownership going to the artist and an automatic notification sent to the land holder.
 *  - When the land holder turns ON `require_approval` in Land Settings, non-owner/non-contributor
 *    placements enter the land holder's approval queue ('guest_requires_owner_approval'); upon owner
 *    approval, the NFT still mints to the proposing artist.
 */
export async function resolveParcelPlacementAccess(
  db,
  { parcelId, user = null, signerAddress = '' }
) {
  const cleanParcelId = normalizeParcelId(parcelId);
  if (!cleanParcelId) {
    throw new McpServiceError('Virtual Land parcelId is required.', 400);
  }
  const [parcelRow, stewardRow, visibleRows, settingsRow] = await Promise.all([
    db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId]).catch(() => null),
    db
      .get('SELECT * FROM land_steward_state WHERE parcel_id = ?', [cleanParcelId])
      .catch(() => null),
    db
      .all(
        'SELECT * FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC',
        [cleanParcelId]
      )
      .catch(() => []),
    db.get('SELECT * FROM land_settings WHERE parcel_id = ?', [cleanParcelId]).catch(() => null)
  ]);

  if (!parcelRow && !stewardRow && (!visibleRows || visibleRows.length === 0)) {
    throw new McpServiceError(
      `Virtual Land parcel ${cleanParcelId} was not found. Publish a sculpture here first to claim it.`,
      404
    );
  }

  const isFrozen = Boolean(settingsRow?.freeze_placements);
  const requireApproval = Boolean(settingsRow?.require_approval);
  const allowContributorEdits = settingsRow ? Boolean(settingsRow.allow_contributor_edits) : true;

  if (isFrozen) {
    const landLabel = await getLatestParcelDisplayName(db, cleanParcelId);
    throw new McpServiceError(
      `Virtual Land "${landLabel}" is frozen — no new sculptures can be placed until the land holder unfreezes it in Land Settings.`,
      403
    );
  }

  const isOwner = await isUserLandOwner(db, {
    parcelId: cleanParcelId,
    user,
    signerAddress
  });
  const isContributor =
    !isOwner && user ? await isUserParcelContributor(db, { parcelId: cleanParcelId, user }) : false;

  const landOwnerSub = String(
    stewardRow?.steward_sub || parcelRow?.first_claimant_sub || visibleRows?.[0]?.creator_sub || ''
  ).trim();
  const landOwnerAddress = String(
    stewardRow?.steward_address ||
      parcelRow?.first_claimant_address ||
      visibleRows?.[0]?.recipient_address ||
      ''
  ).trim();
  const landOwnerUserRow = landOwnerSub
    ? await db.get('SELECT * FROM users WHERE id = ?', [landOwnerSub]).catch(() => null)
    : null;
  const landOwnerUser = landOwnerUserRow || {
    id: landOwnerSub,
    name: stewardRow?.steward_name || visibleRows?.[0]?.creator_name || 'Land Holder',
    username: '',
    wallet_address: landOwnerAddress,
    custom_payout_address: ''
  };

  const geohash =
    parcelRow?.geohash ||
    visibleRows?.[0]?.geohash ||
    cleanParcelId.replace(/^GLAND-/, '').toLowerCase();
  const bounds = decodeGeohashBounds(geohash);
  const parcelCtx = {
    parcelId: cleanParcelId,
    geohash,
    bounds,
    parcelRow: parcelRow || {
      parcel_id: cleanParcelId,
      geohash,
      center_lat: bounds.center[0],
      center_lng: bounds.center[1],
      first_claimant_sub: landOwnerSub,
      first_claimant_address: landOwnerAddress,
      latest_claimant_address: landOwnerAddress
    },
    visibleRows: visibleRows || []
  };

  let mode = 'guest_direct';
  if (isOwner) mode = 'owner_direct';
  else if (isContributor) mode = 'contributor_direct';
  else if (requireApproval) mode = 'guest_requires_owner_approval';

  return {
    parcelCtx,
    isOwner,
    isContributor,
    isFrozen,
    requireApproval,
    allowContributorEdits,
    mode,
    landOwnerSub,
    landOwnerAddress: resolvePreferredOwnerWallet(landOwnerUser) || landOwnerAddress,
    landOwnerUser
  };
}

export async function isUserParcelContributor(db, { parcelId, user }) {
  if (!user?.id || !parcelId) return false;
  const cleanParcelId = normalizeParcelId(parcelId);
  const settings = await db.get('SELECT allow_contributor_edits FROM land_settings WHERE parcel_id = ?', [
    cleanParcelId
  ]);
  if (settings && Number(settings.allow_contributor_edits) === 0) {
    return false;
  }
  const row = await db.get(
    `SELECT * FROM land_contributors
     WHERE parcel_id = ? AND contributor_sub = ? AND can_edit_sculptures = 1`,
    [cleanParcelId, user.id]
  );
  return Boolean(row);
}

export async function checkSculptureEditPermission(
  db,
  { sculptureId, user = null, signerAddress = '', allowHidden = false }
) {
  const row = await db.get('SELECT * FROM sculptures WHERE id = ?', [String(sculptureId || '')]);
  if (!row || (!allowHidden && row.hidden)) {
    throw new McpServiceError('Sculpture not found.', 404);
  }
  const allowed = new Set(resolveUserWalletAddresses(user));
  if (signerAddress && ethers.isAddress(signerAddress)) {
    allowed.add(ethers.getAddress(signerAddress).toLowerCase());
  }
  const currentOwner = String(row.recipient_address || '').toLowerCase();
  if (currentOwner && allowed.has(currentOwner)) {
    return { row, role: 'owner', ownerAddress: row.recipient_address };
  }
  const isAutonomousAgent =
    user?.actorType === 'agent' || String(user?.id || '').startsWith('agent:');
  if (!isAutonomousAgent && (await isUserLandOwner(db, { parcelId: row.parcel_id, user, signerAddress }))) {
    return {
      row,
      role: 'land-owner',
      ownerAddress: resolvePreferredOwnerWallet(user) || signerAddress || row.recipient_address
    };
  }
  if (user && (await isUserParcelContributor(db, { parcelId: row.parcel_id, user }))) {
    const layer = await db.get('SELECT layer_role FROM sculpture_layers WHERE sculpture_id = ?', [row.id]);
    if (layer?.layer_role === 'steward_stage') {
      throw new McpServiceError(
        'Steward stage items (steward_stage) are protected from contributor edits. Add or edit your own artist_work sculptures on this land.',
        403
      );
    }
    return { row, role: 'contributor', ownerAddress: row.recipient_address };
  }
  throw new McpServiceError(
    `Only the property owner, Virtual Land holder, or an authorized IRL Contributor on ${row.parcel_id} can modify this sculpture.`,
    403
  );
}

export async function getLatestParcelDisplayName(db, parcelId) {
  const cleanId = normalizeParcelId(parcelId);
  if (!cleanId) return 'Virtual Land';
  const cur = await db
    .get('SELECT custom_name FROM parcel_curations WHERE parcel_id = ?', [cleanId])
    .catch(() => null);
  const customName = String(cur?.custom_name || '').trim();
  if (customName) return resolveLandDisplayName({ customName });
  const firstSc = await db
    .get(
      'SELECT title, place_name FROM sculptures WHERE parcel_id = ? AND hidden = 0 ORDER BY created_at ASC LIMIT 1',
      [cleanId]
    )
    .catch(() => null);
  return resolveLandDisplayName({
    customName,
    firstSculptureTitle: firstSc?.title || '',
    placeName: firstSc?.place_name || ''
  });
}

export async function fetchSculptureWithModelRow(db, sculptureId) {
  try {
    return await db.get(`${buildSculptureSelectSql({ includeVoxels: true })} WHERE s.id = ?`, [
      sculptureId
    ]);
  } catch (err) {
    if (!isMissingColumnError(err)) throw err;
    return db.get(
      `${buildSculptureSelectSql({ includeVoxels: true, includeExtendedAttribution: false })} WHERE s.id = ?`,
      [sculptureId]
    );
  }
}

export async function upsertAnchorAndRevision(
  db,
  {
    sculptureId,
    parcelId,
    revNum,
    anchorOffset = /** @type {{ dx: number, dy: number, dz: number, yaw: number, scale?: number }} */ ({
      dx: 0,
      dy: 0,
      dz: 0,
      yaw: 0
    }),
    erc4906TxHash = '',
    meshStats = null,
    editorUser,
    editorRole = 'owner',
    modelType = 'voxel',
    voxels = [],
    title = '',
    description = '',
    ipfsMetadataCid = '',
    ipfsModelCid = '',
    ipfsImageCid = '',
    changeSummary = 'Initial publish',
    customModelSnapshot = null
  }
) {
  const now = new Date().toISOString();
  await db.run(
    `INSERT INTO sculpture_anchors (
      sculpture_id, parcel_id, dx, dy, dz, yaw, current_rev, last_erc4906_tx_hash, mesh_stats_json, updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(sculpture_id) DO UPDATE SET
      parcel_id = excluded.parcel_id,
      dx = excluded.dx,
      dy = excluded.dy,
      dz = excluded.dz,
      yaw = excluded.yaw,
      current_rev = excluded.current_rev,
      last_erc4906_tx_hash = CASE
        WHEN excluded.last_erc4906_tx_hash != '' THEN excluded.last_erc4906_tx_hash
        ELSE sculpture_anchors.last_erc4906_tx_hash
      END,
      mesh_stats_json = CASE
        WHEN excluded.mesh_stats_json != '{}' THEN excluded.mesh_stats_json
        ELSE sculpture_anchors.mesh_stats_json
      END,
      updated_at = excluded.updated_at`,
    [
      sculptureId,
      parcelId,
      Number(anchorOffset?.dx || 0),
      Number(anchorOffset?.dy || 0),
      Number(anchorOffset?.dz || 0),
      Number(anchorOffset?.yaw || 0),
      Number(revNum),
      String(erc4906TxHash || ''),
      meshStats ? JSON.stringify(meshStats) : '{}',
      now
    ]
  );

  await db.run(
    `INSERT OR IGNORE INTO sculpture_revisions (
      id, sculpture_id, rev_num, editor_sub, editor_name, editor_role,
      model_type, voxels_json, voxel_count, title, description,
      ipfs_metadata_cid, ipfs_model_cid, ipfs_image_cid,
      change_summary, custom_model_json, anchor_offset_json, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      globalThis.crypto.randomUUID(),
      sculptureId,
      Number(revNum),
      editorUser?.id || '',
      resolveAuthorHandleForStorage(editorUser, 'Creator'),
      editorRole,
      modelType,
      JSON.stringify(voxels || []),
      Array.isArray(voxels) ? voxels.length : 0,
      title,
      description,
      ipfsMetadataCid || '',
      ipfsModelCid || '',
      ipfsImageCid || '',
      String(changeSummary || '').slice(0, 160),
      customModelSnapshot ? JSON.stringify(customModelSnapshot) : '',
      JSON.stringify(anchorOffset || { dx: 0, dy: 0, dz: 0, yaw: 0 }),
      now
    ]
  );
}
