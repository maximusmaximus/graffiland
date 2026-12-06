/**
 * Shared public live game-action feed utilities for SPRAY.LAND.
 *
 * Strictly privacy-safe:
 *  - Never emits emails, email local-part prefixes, raw Google first/last names,
 *    raw private wallet keys, IPs, or hidden sculptures.
 *  - Paired AI agent actions ALWAYS display the primary human collaborator's `@username`
 *    (with `isAiPlaced: true` so UI renders a crisp `AI` badge + collaborator `i` tooltip)
 *    unless the human owner explicitly turned `showAgentNames` ON in profile settings.
 *  - Merges & sorts events newest-first with deterministic deduplication.
 */

import { getTickerSuppressedUserIds } from './abuseGuard.mjs';
import {
  resolveActorAttribution,
  resolveSafeUserAvatar,
  sanitizeAgentDisplayName
} from './userDisplay.mjs';

const EMAIL_LIKE_RE = /^[^@\s]+@[^@\s]+\.[^@\s]+$/;

/**
 * Resolves a strictly privacy-safe public actor handle for the live activity feed.
 * Never returns email addresses, email local-part prefixes, or raw human display names.
 * Never returns an AI agent's raw name unless `showAgentNames` / `showAgentName` is true.
 */
export function sanitizePublicActorHandle({
  username = '',
  fallbackName = '',
  isAgent = false,
  showAgentNames = false,
  showAgentName = false,
  agentName = '',
  userNumber = 0,
  email = '',
  pairedOwnerEmail = ''
} = {}) {
  const allowAgentName = Boolean(showAgentNames || showAgentName);
  const emails = [email, pairedOwnerEmail].filter(Boolean);
  const rawUser = String(username || '').trim().replace(/^@+/, '');
  const cleanUser =
    rawUser && !EMAIL_LIKE_RE.test(rawUser) && !rawUser.includes('@')
      ? rawUser.slice(0, 28)
      : '';

  if (isAgent && allowAgentName) {
    const cleanAgent =
      sanitizeAgentDisplayName(agentName, emails) ||
      sanitizeAgentDisplayName(fallbackName, emails);
    if (cleanAgent) return cleanAgent.slice(0, 28);
  }

  if (cleanUser) {
    return `@${cleanUser}`;
  }

  const num = Number(userNumber || 0);
  if (Number.isFinite(num) && num > 0) {
    return `Creator #${Math.floor(num)}`;
  }

  return isAgent ? 'AI Agent' : 'Explorer';
}

export function sanitizePublicProfileId({ username = '', userId = '' } = {}) {
  const rawUser = String(username || '').trim().replace(/^@+/, '');
  if (rawUser && !EMAIL_LIKE_RE.test(rawUser) && !rawUser.includes('@')) {
    return rawUser;
  }
  const uid = String(userId || '').trim();
  if (uid && !EMAIL_LIKE_RE.test(uid) && !uid.startsWith('agent:')) {
    return uid;
  }
  return '';
}

function toTimestampMs(iso) {
  if (!iso) return 0;
  const t = Date.parse(String(iso));
  return Number.isFinite(t) ? t : 0;
}

function truncateText(text, max = 32) {
  const str = String(text || '').trim();
  if (!str) return '';
  if (str.length <= max) return str;
  return `${str.slice(0, Math.max(1, max - 1))}…`;
}

export function formatRelativeActivityTime(createdAt, nowMs = Date.now()) {
  const ts = toTimestampMs(createdAt);
  if (!ts) return '';
  const diffSec = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffSec < 45) return 'now';
  const diffMin = Math.floor(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m`;
  const diffHr = Math.floor(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h`;
  const diffDay = Math.floor(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d`;
  return `${Math.floor(diffDay / 30)}mo`;
}

export function normalizeActivityEvent(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const createdAt = String(raw.createdAt || '').trim();
  const id = String(raw.id || '').trim();
  if (!id) return null;
  const isAiPlaced = Boolean(raw.isAiPlaced);
  return {
    id,
    type: String(raw.type || 'activity'),
    icon: String(raw.icon || '✨'),
    verb: String(raw.verb || 'updated'),
    actorHandle: String(raw.actorHandle || (isAiPlaced ? 'AI Agent' : 'Explorer')),
    actorProfileId: String(raw.actorProfileId || ''),
    actorAvatar: resolveSafeUserAvatar(raw.actorAvatar || ''),
    isAiPlaced,
    collaboratorHandle: String(raw.collaboratorHandle || ''),
    collaboratorUsername: String(raw.collaboratorUsername || ''),
    collaboratorNote: String(raw.collaboratorNote || ''),
    showAgentName: Boolean(raw.showAgentName),
    targetName: truncateText(raw.targetName || '', 30),
    parcelId: String(raw.parcelId || ''),
    parcelName: truncateText(raw.parcelName || '', 28),
    sculptureId: String(raw.sculptureId || ''),
    detail: truncateText(raw.detail || '', 22),
    createdAt: createdAt || new Date(0).toISOString()
  };
}

function parseSigAgentName(raw) {
  const s = String(raw || '').trim();
  if (!s) return '';
  if (s.includes(' via ')) {
    return s.split(' via ').slice(1).join(' via ').trim();
  }
  return s;
}

/**
 * Merges raw DB rows from public game tables into a unified newest-first live ticker feed.
 */
export function buildPublicActivityFeed({
  sculptures = [],
  lands = [],
  transfers = [],
  landTransfers = [],
  listings = [],
  landListings = [],
  questCompletions = [],
  revisions = [],
  awakenedLands = [],
  limit = 25
} = {}) {
  const maxItems = Math.max(1, Math.min(50, Number(limit) || 25));
  const out = [];

  for (const row of sculptures || []) {
    if (!row || !row.id || Number(row.hidden || 0) === 1) continue;
    const isModel = Boolean(row.has_custom_model || row.model_type === 'custom-3d');
    const parsedSigAgent = parseSigAgentName(row.sig_agent_name || '');
    const creatorSub = String(row.creator_sub || '');
    const isAgent = Boolean(
      row.is_ai_placed === true ||
        Number(row.is_ai_placed || 0) === 1 ||
        String(row.layer_role || '') === 'steward_stage' ||
        creatorSub.startsWith('agent:') ||
        String(row.layer_agent_id || '').trim() ||
        String(row.layer_agent_name || '').trim() ||
        (parsedSigAgent && parsedSigAgent.toLowerCase() !== 'mobile-delegated-publish')
    );
    const parcelName = String(row.parcel_name || row.custom_name || row.place_name || '').trim();
    const internalEmails = [row.email || '', row.paired_owner_email || ''].filter(Boolean);
    const candidateAgentName =
      sanitizeAgentDisplayName(row.agent_name || '', internalEmails) ||
      sanitizeAgentDisplayName(row.layer_agent_name || '', internalEmails) ||
      sanitizeAgentDisplayName(parsedSigAgent, internalEmails) ||
      sanitizeAgentDisplayName(row.paired_agent_name || '', internalEmails) ||
      sanitizeAgentDisplayName(row.registered_agent_name || '', internalEmails) ||
      (creatorSub.startsWith('agent:')
        ? sanitizeAgentDisplayName(row.creator_name || '', internalEmails)
        : '');
    const showAgentNamesPref = Boolean(
      row.show_agent_name === true ||
        row.show_agent_names === true ||
        (row.paired_owner_sub
          ? Number(row.paired_owner_show_agent_names || 0) === 1
          : Number(row.show_agent_names || 0) === 1)
    );
    const attr = resolveActorAttribution(
      {
        id: creatorSub,
        username: row.username || '',
        avatarImage: row.avatar_image || '',
        userNumber: row.user_number || 0,
        email: row.email || '',
        pairedOwnerSub: row.paired_owner_sub || '',
        pairedOwnerUsername: row.paired_owner_username || '',
        pairedOwnerAvatar: row.paired_owner_avatar || '',
        pairedOwnerUserNumber: row.paired_owner_user_number || 0,
        pairedOwnerEmail: row.paired_owner_email || '',
        isAiPlaced: isAgent,
        agentName: candidateAgentName,
        showAgentNames: showAgentNamesPref
      },
      { fallback: isAgent ? 'AI Agent' : 'Explorer', includeAt: true }
    );
    const actorProfileId = sanitizePublicProfileId({
      username: attr.primaryUsername,
      userId: attr.primarySub
    });
    out.push(
      normalizeActivityEvent({
        id: `sc:${row.id}`,
        type: isModel ? 'model_placed' : 'sculpture_published',
        icon: isModel ? '🗿' : '🎨',
        verb: isModel ? 'placed' : 'sprayed',
        actorHandle: attr.displayHandle,
        actorProfileId,
        actorAvatar: attr.avatar,
        isAiPlaced: attr.isAiPlaced,
        collaboratorHandle: attr.primaryHandle,
        collaboratorUsername: attr.primaryUsername,
        collaboratorNote: attr.collaboratorNote,
        showAgentName: attr.showAgentName,
        targetName: row.title || '3D Art',
        parcelId: row.parcel_id || '',
        parcelName: parcelName || 'Land',
        sculptureId: row.id,
        detail: '',
        createdAt: row.created_at
      })
    );
  }

  for (const row of lands || []) {
    if (!row || !row.parcel_id) continue;
    const ownerSub = String(row.owner_sub || row.first_claimant_sub || '');
    const stewardSub = String(row.steward_sub || '');
    const isAgent = Boolean(
      row.is_ai_placed === true ||
        Number(row.is_ai_placed || 0) === 1 ||
        String(row.steward_type || '') === 'agent' ||
        ownerSub.startsWith('agent:') ||
        stewardSub.startsWith('agent:')
    );
    const landName = String(row.custom_name || row.parcel_name || '').trim() || 'New Land';
    const internalEmails = [row.email || '', row.paired_owner_email || ''].filter(Boolean);
    const candidateAgentName =
      sanitizeAgentDisplayName(row.agent_name || '', internalEmails) ||
      sanitizeAgentDisplayName(row.paired_agent_name || '', internalEmails) ||
      sanitizeAgentDisplayName(row.registered_agent_name || '', internalEmails) ||
      (isAgent && (ownerSub.startsWith('agent:') || stewardSub.startsWith('agent:'))
        ? sanitizeAgentDisplayName(row.steward_name || '', internalEmails)
        : '');
    const showAgentNamesPref = Boolean(
      row.show_agent_name === true ||
        row.show_agent_names === true ||
        (row.paired_owner_sub
          ? Number(row.paired_owner_show_agent_names || 0) === 1
          : Number(row.show_agent_names || 0) === 1)
    );
    const attr = resolveActorAttribution(
      {
        id: ownerSub || stewardSub,
        username: row.username || '',
        avatarImage: row.avatar_image || '',
        userNumber: row.user_number || 0,
        email: row.email || '',
        pairedOwnerSub: row.paired_owner_sub || '',
        pairedOwnerUsername: row.paired_owner_username || '',
        pairedOwnerAvatar: row.paired_owner_avatar || '',
        pairedOwnerUserNumber: row.paired_owner_user_number || 0,
        pairedOwnerEmail: row.paired_owner_email || '',
        isAiPlaced: isAgent,
        agentName: candidateAgentName,
        showAgentNames: showAgentNamesPref
      },
      { fallback: isAgent ? 'AI Agent' : 'Explorer', includeAt: true }
    );
    const actorProfileId = sanitizePublicProfileId({
      username: attr.primaryUsername,
      userId: attr.primarySub
    });
    out.push(
      normalizeActivityEvent({
        id: `land:${row.parcel_id}`,
        type: 'land_claimed',
        icon: '🗺️',
        verb: 'claimed',
        actorHandle: attr.displayHandle,
        actorProfileId,
        actorAvatar: attr.avatar,
        isAiPlaced: attr.isAiPlaced,
        collaboratorHandle: attr.primaryHandle,
        collaboratorUsername: attr.primaryUsername,
        collaboratorNote: attr.collaboratorNote,
        showAgentName: attr.showAgentName,
        targetName: landName,
        parcelId: row.parcel_id,
        parcelName: landName,
        sculptureId: '',
        detail: '',
        createdAt: row.claimed_at || row.updated_at
      })
    );
  }

  for (const row of awakenedLands || []) {
    if (!row || !row.parcel_id || !row.awakened_at) continue;
    const landName = String(row.custom_name || '').trim() || 'Land';
    const actorHandle = sanitizePublicActorHandle({
      username: row.username,
      userNumber: row.user_number
    });
    const actorProfileId = sanitizePublicProfileId({
      username: row.username,
      userId: row.first_human_sub || row.last_human_interaction_sub
    });
    out.push(
      normalizeActivityEvent({
        id: `awake:${row.parcel_id}:${row.awakened_at}`,
        type: 'land_awakened',
        icon: '🔥',
        verb: 'awakened',
        actorHandle,
        actorProfileId,
        actorAvatar: String(row.avatar_image || ''),
        targetName: landName,
        parcelId: row.parcel_id,
        parcelName: landName,
        sculptureId: '',
        detail: 'IRL',
        createdAt: row.awakened_at
      })
    );
  }

  for (const row of questCompletions || []) {
    if (!row || !row.id) continue;
    const landName = String(row.custom_name || '').trim() || 'Land';
    const actorHandle = sanitizePublicActorHandle({
      username: row.username,
      userNumber: row.user_number
    });
    const actorProfileId = sanitizePublicProfileId({ username: row.username, userId: row.artist_sub });
    const xp = Number(row.xp_awarded || 0);
    out.push(
      normalizeActivityEvent({
        id: `quest:${row.id}`,
        type: 'quest_completed',
        icon: '⚡',
        verb: 'cleared quest on',
        actorHandle,
        actorProfileId,
        actorAvatar: String(row.avatar_image || ''),
        targetName: landName,
        parcelId: row.parcel_id || '',
        parcelName: landName,
        sculptureId: row.sculpture_id || '',
        detail: xp > 0 ? `+${xp} XP` : '',
        createdAt: row.created_at
      })
    );
  }

  for (const row of listings || []) {
    if (!row || !row.id) continue;
    const isSold = String(row.status || '') === 'sold' && Boolean(row.sold_at);
    const actorHandle = sanitizePublicActorHandle({
      username: isSold ? row.buyer_username : row.seller_username,
      userNumber: isSold ? row.buyer_user_number : row.seller_user_number
    });
    const actorProfileId = sanitizePublicProfileId({
      username: isSold ? row.buyer_username : row.seller_username,
      userId: isSold ? row.buyer_sub : row.seller_sub
    });
    const price = Number(row.price_eth || 0);
    out.push(
      normalizeActivityEvent({
        id: `mkt:${row.id}:${isSold ? 'sold' : 'list'}`,
        type: isSold ? 'marketplace_sold' : 'marketplace_listed',
        icon: isSold ? '💎' : '🏷️',
        verb: isSold ? 'bought' : 'listed',
        actorHandle,
        actorProfileId,
        actorAvatar: String((isSold ? row.buyer_avatar : row.seller_avatar) || ''),
        targetName: row.sculpture_title || '3D Art',
        parcelId: row.parcel_id || '',
        parcelName: String(row.custom_name || '').trim() || 'Land',
        sculptureId: row.sculpture_id || '',
        detail: price > 0 ? `${price} ETH` : '',
        createdAt: isSold ? row.sold_at : row.created_at
      })
    );
  }

  for (const row of landListings || []) {
    if (!row || !row.id) continue;
    const isSold = String(row.status || '') === 'sold' && Boolean(row.sold_at);
    const landName = String(row.custom_name || '').trim() || 'Land';
    const actorHandle = sanitizePublicActorHandle({
      username: isSold ? row.buyer_username : row.seller_username,
      userNumber: isSold ? row.buyer_user_number : row.seller_user_number
    });
    const actorProfileId = sanitizePublicProfileId({
      username: isSold ? row.buyer_username : row.seller_username,
      userId: isSold ? row.buyer_sub : row.seller_sub
    });
    const price = Number(row.price_eth || 0);
    out.push(
      normalizeActivityEvent({
        id: `landmkt:${row.id}:${isSold ? 'sold' : 'list'}`,
        type: isSold ? 'land_sold' : 'land_listed',
        icon: isSold ? '👑' : '🏷️',
        verb: isSold ? 'bought land' : 'listed land',
        actorHandle,
        actorProfileId,
        actorAvatar: String((isSold ? row.buyer_avatar : row.seller_avatar) || ''),
        targetName: landName,
        parcelId: row.parcel_id || '',
        parcelName: landName,
        sculptureId: '',
        detail: price > 0 ? `${price} ETH` : '',
        createdAt: isSold ? row.sold_at : row.created_at
      })
    );
  }

  for (const row of transfers || []) {
    if (!row || !row.id) continue;
    const actorHandle = sanitizePublicActorHandle({
      username: row.username,
      userNumber: row.user_number
    });
    const actorProfileId = sanitizePublicProfileId({
      username: row.username,
      userId: row.transferred_by_sub
    });
    out.push(
      normalizeActivityEvent({
        id: `tx:${row.id}`,
        type: 'sculpture_transferred',
        icon: '📤',
        verb: 'transferred',
        actorHandle,
        actorProfileId,
        actorAvatar: String(row.avatar_image || ''),
        targetName: row.sculpture_title || 'NFT Art',
        parcelId: row.parcel_id || '',
        parcelName: String(row.custom_name || '').trim() || 'Land',
        sculptureId: row.sculpture_id || '',
        detail: '',
        createdAt: row.created_at
      })
    );
  }

  for (const row of landTransfers || []) {
    if (!row || !row.id) continue;
    const landName = String(row.custom_name || '').trim() || 'Land';
    const actorHandle = sanitizePublicActorHandle({
      username: row.username,
      userNumber: row.user_number
    });
    const actorProfileId = sanitizePublicProfileId({
      username: row.username,
      userId: row.transferred_by_sub || row.from_sub
    });
    out.push(
      normalizeActivityEvent({
        id: `landtx:${row.id}`,
        type: 'land_deed_transferred',
        icon: '📜',
        verb: 'transferred deed',
        actorHandle,
        actorProfileId,
        actorAvatar: String(row.avatar_image || ''),
        targetName: landName,
        parcelId: row.parcel_id || '',
        parcelName: landName,
        sculptureId: '',
        detail: '',
        createdAt: row.created_at
      })
    );
  }

  for (const row of revisions || []) {
    if (!row || !row.id || Number(row.rev_num || 1) <= 1) continue;
    const editorSub = String(row.editor_sub || '');
    const isAgent = Boolean(
      editorSub.startsWith('agent:') ||
        String(row.editor_role || '').toLowerCase() === 'agent' ||
        String(row.editor_role || '').toLowerCase() === 'mcp-agent' ||
        String(row.editor_role || '').toLowerCase() === 'land-owner-agent'
    );
    const attr = resolveActorAttribution(
      {
        id: editorSub,
        username: row.username || '',
        avatarImage: row.avatar_image || '',
        userNumber: row.user_number || 0,
        email: row.email || '',
        pairedOwnerSub: row.paired_owner_sub || '',
        pairedOwnerUsername: row.paired_owner_username || '',
        pairedOwnerAvatar: row.paired_owner_avatar || '',
        pairedOwnerUserNumber: row.paired_owner_user_number || 0,
        pairedOwnerEmail: row.paired_owner_email || '',
        isAiPlaced: isAgent,
        agentName: row.paired_agent_name || row.registered_agent_name || '',
        showAgentNames: Boolean(
          row.paired_owner_sub
            ? Number(row.paired_owner_show_agent_names || 0) === 1
            : Number(row.show_agent_names || 0) === 1
        )
      },
      { fallback: isAgent ? 'AI Agent' : 'Explorer', includeAt: true }
    );
    const actorProfileId = sanitizePublicProfileId({
      username: attr.primaryUsername,
      userId: attr.primarySub
    });
    out.push(
      normalizeActivityEvent({
        id: `rev:${row.id}`,
        type: 'sculpture_revised',
        icon: '✨',
        verb: 'updated',
        actorHandle: attr.displayHandle,
        actorProfileId,
        actorAvatar: attr.avatar,
        isAiPlaced: attr.isAiPlaced,
        collaboratorHandle: attr.primaryHandle,
        collaboratorUsername: attr.primaryUsername,
        collaboratorNote: attr.collaboratorNote,
        showAgentName: attr.showAgentName,
        targetName: row.sculpture_title || '3D Art',
        parcelId: row.parcel_id || '',
        parcelName: String(row.custom_name || '').trim() || 'Land',
        sculptureId: row.sculpture_id || '',
        detail: `v${row.rev_num}`,
        createdAt: row.created_at
      })
    );
  }

  const seen = new Set();
  const deduped = [];
  for (const ev of out) {
    if (!ev || seen.has(ev.id)) continue;
    seen.add(ev.id);
    deduped.push(ev);
  }
  deduped.sort((a, b) => toTimestampMs(b.createdAt) - toTimestampMs(a.createdAt));
  return deduped.slice(0, maxItems);
}

/**
 * Fallback/live-merge helper on the client using already-loaded sculptures, parcels, and listings
 * so the desktop ticker is populated instantaneously even before `/api/activity` responds.
 */
export function deriveActivityFromClientState({
  sculptures = [],
  parcels = [],
  listings = [],
  limit = 20
} = {}) {
  const parcelNameMap = new Map();
  for (const p of parcels || []) {
    if (!p?.parcelId) continue;
    const name = String(p.customName || p.displayName || '').trim();
    if (name) parcelNameMap.set(p.parcelId, name);
  }

  const scRows = (sculptures || [])
    .filter((s) => s && s.id && !s.hidden && !s.isPendingPreview)
    .map((s) => ({
      id: s.id,
      title: s.title || '3D Art',
      parcel_id: s.parcelId || '',
      parcel_name: parcelNameMap.get(s.parcelId) || s.parcelName || s.placeName || '',
      creator_sub: s.creatorSub || '',
      username: s.creatorUsername || '',
      avatar_image: s.creatorAvatar || '',
      is_ai_placed: Boolean(s.isAiPlaced),
      paired_owner_sub: s.collaboratorSub || '',
      paired_owner_username: s.collaboratorUsername || '',
      agent_name: s.showAgentName ? s.agentName || '' : '',
      show_agent_name: Boolean(s.showAgentName),
      model_type: s.modelType || '',
      layer_role: s.layerRole || '',
      created_at: s.createdAt || ''
    }));

  const landRows = (parcels || [])
    .filter((p) => p && p.parcelId && (p.createdAt || p.updatedAt || p.claimedAt))
    .map((p) => ({
      parcel_id: p.parcelId,
      custom_name: p.customName || p.displayName || '',
      owner_sub: p.ownerSub || p.stewardSub || '',
      steward_sub: p.stewardSub || '',
      username: p.ownerUsername || p.stewardUsername || '',
      avatar_image: p.ownerAvatar || p.stewardAvatar || '',
      steward_type: p.stewardType || 'human',
      is_ai_placed: Boolean(p.isAiPlaced || p.stewardType === 'agent'),
      paired_owner_sub: p.collaboratorSub || '',
      paired_owner_username: p.collaboratorUsername || '',
      agent_name: p.showAgentName ? p.agentName || '' : '',
      show_agent_name: Boolean(p.showAgentName),
      claimed_at: p.claimedAt || p.createdAt || p.updatedAt || ''
    }));

  const listingRows = (listings || [])
    .filter((l) => l && l.id)
    .map((l) => ({
      id: l.id,
      sculpture_id: l.sculptureId || '',
      sculpture_title: l.sculptureTitle || '3D Art',
      parcel_id: l.parcelId || '',
      custom_name: parcelNameMap.get(l.parcelId) || l.parcelName || '',
      seller_sub: l.sellerSub || '',
      seller_username: l.sellerUsername || '',
      seller_avatar: l.sellerAvatar || '',
      buyer_sub: l.buyerSub || '',
      buyer_username: l.buyerUsername || '',
      price_eth: l.priceEth || 0,
      status: l.status || 'active',
      created_at: l.createdAt || '',
      sold_at: l.soldAt || ''
    }));

  return buildPublicActivityFeed({
    sculptures: scRows,
    lands: landRows,
    listings: listingRows,
    limit
  });
}

const SCULPTURE_PAIRED_OWNER_EXPR = `
  COALESCE(
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT mp.owner_sub
      FROM mcp_pairings mp
      WHERE mp.owner_sub != ''
        AND mp.owner_sub NOT LIKE 'agent:%'
        AND (
          LOWER(mp.agent_address) = LOWER(SUBSTR(s.creator_sub, 7))
          OR LOWER(mp.owner_address) = LOWER(SUBSTR(s.creator_sub, 7))
        )
      ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT hu.id
      FROM users hu
      WHERE hu.id NOT LIKE 'agent:%'
        AND (
          LOWER(hu.wallet_address) = LOWER(SUBSTR(s.creator_sub, 7))
          OR LOWER(hu.custom_payout_address) = LOWER(SUBSTR(s.creator_sub, 7))
        )
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' THEN (
      SELECT sr.owner_sub
      FROM land_signature_requests sr
      WHERE sr.sculpture_id = s.id
        AND sr.status IN ('signed', 'executed', 'completed')
        AND sr.owner_sub != ''
        AND sr.owner_sub NOT LIKE 'agent:%'
      ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' AND COALESCE(sl.layer_role, '') = 'steward_stage' AND COALESCE(pc.owner_sub, '') != '' AND pc.owner_sub NOT LIKE 'agent:%' THEN pc.owner_sub ELSE NULL END,
    CASE WHEN s.creator_sub LIKE 'agent:%' AND COALESCE(sl.layer_role, '') = 'steward_stage' AND COALESCE(lss.steward_sub, '') != '' AND lss.steward_sub NOT LIKE 'agent:%' THEN lss.steward_sub ELSE NULL END,
    ''
  )
`;

const LAND_AGENT_SUB_EXPR = `COALESCE(NULLIF(pc.owner_sub, ''), NULLIF(lss.steward_sub, ''), lp.first_claimant_sub, '')`;

const LAND_PAIRED_OWNER_EXPR = `
  COALESCE(
    CASE WHEN ${LAND_AGENT_SUB_EXPR} LIKE 'agent:%' THEN (
      SELECT mp.owner_sub
      FROM mcp_pairings mp
      WHERE mp.owner_sub != ''
        AND mp.owner_sub NOT LIKE 'agent:%'
        AND (
          LOWER(mp.agent_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
          OR LOWER(mp.owner_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
        )
      ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
      LIMIT 1
    ) ELSE NULL END,
    CASE WHEN ${LAND_AGENT_SUB_EXPR} LIKE 'agent:%' THEN (
      SELECT hu.id
      FROM users hu
      WHERE hu.id NOT LIKE 'agent:%'
        AND (
          LOWER(hu.wallet_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
          OR LOWER(hu.custom_payout_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
        )
      LIMIT 1
    ) ELSE NULL END,
    ''
  )
`;

/**
 * Shared DB-adapter query helper for Express (SQLite `chatDb`) and Cloudflare Worker (D1 `d1Adapter`).
 * Strictly outputs ONLY public, non-PII fields (emails are used solely inside
 * `buildPublicActivityFeed` to reject email-prefix leaks and are NEVER emitted).
 */
export async function queryPublicActivityFeed(db, { limit = 25 } = {}) {
  const maxItems = Math.max(1, Math.min(40, Number(limit) || 25));
  const perSourceLimit = Math.max(8, Math.min(24, maxItems));
  const safeAll = async (sql, params = []) => {
    try {
      const rows = await db.all(sql, params);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return [];
    }
  };
  const safeAllWithFallback = async (primarySql, fallbackSql, params = []) => {
    try {
      const rows = await db.all(primarySql, params);
      return Array.isArray(rows) ? rows : [];
    } catch {
      return safeAll(fallbackSql, params);
    }
  };

  const [
    sculptures,
    lands,
    awakenedLands,
    questCompletions,
    listings,
    landListings,
    transfers,
    landTransfers,
    revisions
  ] = await Promise.all([
    safeAllWithFallback(
      `SELECT
         s.id,
         s.title,
         s.parcel_id,
         s.place_name,
         s.creator_sub,
         s.creator_name,
         s.hidden,
         s.created_at,
         u.username,
         u.avatar_image,
         u.user_number,
         u.email,
         COALESCE(u.show_agent_names, 0) AS show_agent_names,
         pc.custom_name AS parcel_name,
         sl.layer_role,
         COALESCE(sl.agent_id, '') AS layer_agent_id,
         COALESCE(sl.agent_name, '') AS layer_agent_name,
         COALESCE(aa.name, '') AS registered_agent_name,
         COALESCE(pu.id, '') AS paired_owner_sub,
         COALESCE(pu.username, '') AS paired_owner_username,
         COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
         COALESCE(pu.user_number, 0) AS paired_owner_user_number,
         COALESCE(pu.email, '') AS paired_owner_email,
         COALESCE(pu.show_agent_names, 0) AS paired_owner_show_agent_names,
         COALESCE((
           SELECT mp.agent_name
           FROM mcp_pairings mp
           WHERE s.creator_sub LIKE 'agent:%'
             AND mp.agent_name != ''
             AND (
               LOWER(mp.agent_address) = LOWER(SUBSTR(s.creator_sub, 7))
               OR LOWER(mp.owner_address) = LOWER(SUBSTR(s.creator_sub, 7))
             )
           ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
           LIMIT 1
         ), '') AS paired_agent_name,
         COALESCE((
           SELECT sr.agent_name
           FROM land_signature_requests sr
           WHERE sr.sculpture_id = s.id
             AND sr.action = 'create_sculpture'
             AND sr.status IN ('signed', 'executed', 'completed')
             AND sr.agent_name != ''
             AND sr.agent_name != 'mobile-delegated-publish'
             AND (sr.requested_by = 'agent' OR (sr.requested_by = 'guest_proposal' AND sr.agent_name LIKE '% via %'))
           ORDER BY COALESCE(sr.updated_at, sr.created_at) DESC
           LIMIT 1
         ), '') AS sig_agent_name,
         CASE WHEN sm.sculpture_id IS NOT NULL THEN 1 ELSE 0 END AS has_custom_model
       FROM sculptures s
       LEFT JOIN users u ON u.id = s.creator_sub
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN sculpture_layers sl ON sl.sculpture_id = s.id
       LEFT JOIN land_steward_state lss ON lss.parcel_id = s.parcel_id
       LEFT JOIN agent_accounts aa ON aa.agent_id = s.creator_sub
       LEFT JOIN users pu ON pu.id = ${SCULPTURE_PAIRED_OWNER_EXPR}
       LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
       WHERE COALESCE(s.hidden, 0) = 0
       ORDER BY s.created_at DESC
       LIMIT ?`,
      `SELECT
         s.id,
         s.title,
         s.parcel_id,
         s.place_name,
         s.creator_sub,
         s.creator_name,
         s.hidden,
         s.created_at,
         u.username,
         u.avatar_image,
         u.user_number,
         u.email,
         pc.custom_name AS parcel_name,
         sl.layer_role,
         COALESCE(sl.agent_id, '') AS layer_agent_id,
         COALESCE(pu.id, '') AS paired_owner_sub,
         COALESCE(pu.username, '') AS paired_owner_username,
         COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
         COALESCE(pu.user_number, 0) AS paired_owner_user_number,
         COALESCE(pu.email, '') AS paired_owner_email,
         CASE WHEN sm.sculpture_id IS NOT NULL THEN 1 ELSE 0 END AS has_custom_model
       FROM sculptures s
       LEFT JOIN users u ON u.id = s.creator_sub
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN sculpture_layers sl ON sl.sculpture_id = s.id
       LEFT JOIN land_steward_state lss ON lss.parcel_id = s.parcel_id
       LEFT JOIN users pu ON pu.id = ${SCULPTURE_PAIRED_OWNER_EXPR}
       LEFT JOIN sculpture_models sm ON sm.sculpture_id = s.id
       WHERE COALESCE(s.hidden, 0) = 0
       ORDER BY s.created_at DESC
       LIMIT ?`,
      [perSourceLimit]
    ),
    safeAllWithFallback(
      `SELECT
         lp.parcel_id,
         lp.first_claimant_sub,
         lp.updated_at,
         pc.custom_name,
         pc.owner_sub,
         lss.steward_sub,
         lss.steward_type,
         lss.steward_name,
         lss.claimed_at,
         u.username,
         u.avatar_image,
         u.user_number,
         u.email,
         COALESCE(u.show_agent_names, 0) AS show_agent_names,
         COALESCE(aa.name, '') AS registered_agent_name,
         COALESCE(pu.id, '') AS paired_owner_sub,
         COALESCE(pu.username, '') AS paired_owner_username,
         COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
         COALESCE(pu.user_number, 0) AS paired_owner_user_number,
         COALESCE(pu.email, '') AS paired_owner_email,
         COALESCE(pu.show_agent_names, 0) AS paired_owner_show_agent_names,
         COALESCE((
           SELECT mp.agent_name
           FROM mcp_pairings mp
           WHERE ${LAND_AGENT_SUB_EXPR} LIKE 'agent:%'
             AND mp.agent_name != ''
             AND (
               LOWER(mp.agent_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
               OR LOWER(mp.owner_address) = LOWER(SUBSTR(${LAND_AGENT_SUB_EXPR}, 7))
             )
           ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
           LIMIT 1
         ), '') AS paired_agent_name
       FROM land_parcels lp
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       LEFT JOIN land_steward_state lss ON lss.parcel_id = lp.parcel_id
       LEFT JOIN users u ON u.id = ${LAND_AGENT_SUB_EXPR}
       LEFT JOIN agent_accounts aa ON aa.agent_id = ${LAND_AGENT_SUB_EXPR}
       LEFT JOIN users pu ON pu.id = ${LAND_PAIRED_OWNER_EXPR}
       ORDER BY COALESCE(NULLIF(lss.claimed_at, ''), lp.updated_at) DESC
       LIMIT ?`,
      `SELECT
         lp.parcel_id,
         lp.first_claimant_sub,
         lp.updated_at,
         pc.custom_name,
         pc.owner_sub,
         lss.steward_sub,
         lss.steward_type,
         lss.steward_name,
         lss.claimed_at,
         u.username,
         u.avatar_image,
         u.user_number,
         u.email,
         COALESCE(pu.id, '') AS paired_owner_sub,
         COALESCE(pu.username, '') AS paired_owner_username,
         COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
         COALESCE(pu.user_number, 0) AS paired_owner_user_number,
         COALESCE(pu.email, '') AS paired_owner_email
       FROM land_parcels lp
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       LEFT JOIN land_steward_state lss ON lss.parcel_id = lp.parcel_id
       LEFT JOIN users u ON u.id = ${LAND_AGENT_SUB_EXPR}
       LEFT JOIN users pu ON pu.id = ${LAND_PAIRED_OWNER_EXPR}
       ORDER BY COALESCE(NULLIF(lss.claimed_at, ''), lp.updated_at) DESC
       LIMIT ?`,
      [perSourceLimit]
    ),
    safeAll(
      `SELECT
         lss.parcel_id,
         lss.awakened_at,
         lss.first_human_sub,
         lss.last_human_interaction_sub,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number
       FROM land_steward_state lss
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lss.parcel_id
       LEFT JOIN users u ON u.id = COALESCE(NULLIF(lss.first_human_sub, ''), lss.last_human_interaction_sub)
       WHERE lss.awakened_at != ''
       ORDER BY lss.awakened_at DESC
       LIMIT ?`,
      [Math.min(12, perSourceLimit)]
    ),
    safeAll(
      `SELECT
         qc.id,
         qc.parcel_id,
         qc.sculpture_id,
         qc.artist_sub,
         qc.xp_awarded,
         qc.created_at,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number
       FROM land_quest_completions qc
       LEFT JOIN parcel_curations pc ON pc.parcel_id = qc.parcel_id
       LEFT JOIN users u ON u.id = qc.artist_sub
       ORDER BY qc.created_at DESC
       LIMIT ?`,
      [Math.min(12, perSourceLimit)]
    ),
    safeAll(
      `SELECT
         ml.id,
         ml.sculpture_id,
         ml.parcel_id,
         ml.seller_sub,
         ml.buyer_sub,
         ml.price_eth,
         ml.status,
         ml.created_at,
         ml.sold_at,
         s.title AS sculpture_title,
         pc.custom_name,
         su.username AS seller_username,
         su.avatar_image AS seller_avatar,
         su.user_number AS seller_user_number,
         bu.username AS buyer_username,
         bu.avatar_image AS buyer_avatar,
         bu.user_number AS buyer_user_number
       FROM marketplace_listings ml
       LEFT JOIN sculptures s ON s.id = ml.sculpture_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = ml.parcel_id
       LEFT JOIN users su ON su.id = ml.seller_sub
       LEFT JOIN users bu ON bu.id = ml.buyer_sub
       WHERE ml.status IN ('active', 'sold') AND COALESCE(s.hidden, 0) = 0
       ORDER BY COALESCE(NULLIF(ml.sold_at, ''), ml.created_at) DESC
       LIMIT ?`,
      [Math.min(12, perSourceLimit)]
    ),
    safeAll(
      `SELECT
         lml.id,
         lml.parcel_id,
         lml.seller_sub,
         lml.buyer_sub,
         lml.price_eth,
         lml.status,
         lml.created_at,
         lml.sold_at,
         pc.custom_name,
         su.username AS seller_username,
         su.avatar_image AS seller_avatar,
         su.user_number AS seller_user_number,
         bu.username AS buyer_username,
         bu.avatar_image AS buyer_avatar,
         bu.user_number AS buyer_user_number
       FROM land_marketplace_listings lml
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lml.parcel_id
       LEFT JOIN users su ON su.id = lml.seller_sub
       LEFT JOIN users bu ON bu.id = lml.buyer_sub
       WHERE lml.status IN ('active', 'sold')
       ORDER BY COALESCE(NULLIF(lml.sold_at, ''), lml.created_at) DESC
       LIMIT ?`,
      [Math.min(10, perSourceLimit)]
    ),
    safeAll(
      `SELECT
         st.id,
         st.sculpture_id,
         st.transferred_by_sub,
         st.created_at,
         s.title AS sculpture_title,
         s.parcel_id,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number
       FROM sculpture_transfers st
       LEFT JOIN sculptures s ON s.id = st.sculpture_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN users u ON u.id = st.transferred_by_sub
       WHERE COALESCE(s.hidden, 0) = 0
       ORDER BY st.created_at DESC
       LIMIT ?`,
      [Math.min(10, perSourceLimit)]
    ),
    safeAll(
      `SELECT
         ldt.id,
         ldt.parcel_id,
         ldt.from_sub,
         ldt.transferred_by_sub,
         ldt.created_at,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number
       FROM land_deed_transfers ldt
       LEFT JOIN parcel_curations pc ON pc.parcel_id = ldt.parcel_id
       LEFT JOIN users u ON u.id = COALESCE(NULLIF(ldt.transferred_by_sub, ''), ldt.from_sub)
       ORDER BY ldt.created_at DESC
       LIMIT ?`,
      [Math.min(10, perSourceLimit)]
    ),
    safeAllWithFallback(
      `SELECT
         sr.id,
         sr.sculpture_id,
         sr.rev_num,
         sr.editor_sub,
         sr.editor_role,
         sr.created_at,
         s.title AS sculpture_title,
         s.parcel_id,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number,
         u.email,
         COALESCE(u.show_agent_names, 0) AS show_agent_names,
         COALESCE(aa.name, '') AS registered_agent_name,
         COALESCE(pu.id, '') AS paired_owner_sub,
         COALESCE(pu.username, '') AS paired_owner_username,
         COALESCE(pu.avatar_image, '') AS paired_owner_avatar,
         COALESCE(pu.user_number, 0) AS paired_owner_user_number,
         COALESCE(pu.email, '') AS paired_owner_email,
         COALESCE(pu.show_agent_names, 0) AS paired_owner_show_agent_names,
         COALESCE((
           SELECT mp.agent_name
           FROM mcp_pairings mp
           WHERE sr.editor_sub LIKE 'agent:%'
             AND mp.agent_name != ''
             AND (
               LOWER(mp.agent_address) = LOWER(SUBSTR(sr.editor_sub, 7))
               OR LOWER(mp.owner_address) = LOWER(SUBSTR(sr.editor_sub, 7))
             )
           ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
           LIMIT 1
         ), '') AS paired_agent_name
       FROM sculpture_revisions sr
       LEFT JOIN sculptures s ON s.id = sr.sculpture_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN users u ON u.id = sr.editor_sub
       LEFT JOIN agent_accounts aa ON aa.agent_id = sr.editor_sub
       LEFT JOIN users pu ON pu.id = (
         CASE WHEN sr.editor_sub LIKE 'agent:%' THEN (
           SELECT mp.owner_sub
           FROM mcp_pairings mp
           WHERE mp.owner_sub != ''
             AND mp.owner_sub NOT LIKE 'agent:%'
             AND (
               LOWER(mp.agent_address) = LOWER(SUBSTR(sr.editor_sub, 7))
               OR LOWER(mp.owner_address) = LOWER(SUBSTR(sr.editor_sub, 7))
             )
           ORDER BY CASE WHEN mp.status = 'connected' THEN 0 ELSE 1 END, mp.last_active_at DESC
           LIMIT 1
         ) ELSE NULL END
       )
       WHERE sr.rev_num > 1 AND COALESCE(s.hidden, 0) = 0
       ORDER BY sr.created_at DESC
       LIMIT ?`,
      `SELECT
         sr.id,
         sr.sculpture_id,
         sr.rev_num,
         sr.editor_sub,
         sr.editor_role,
         sr.created_at,
         s.title AS sculpture_title,
         s.parcel_id,
         pc.custom_name,
         u.username,
         u.avatar_image,
         u.user_number
       FROM sculpture_revisions sr
       LEFT JOIN sculptures s ON s.id = sr.sculpture_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = s.parcel_id
       LEFT JOIN users u ON u.id = sr.editor_sub
       WHERE sr.rev_num > 1 AND COALESCE(s.hidden, 0) = 0
       ORDER BY sr.created_at DESC
       LIMIT ?`,
      [Math.min(10, perSourceLimit)]
    )
  ]);

  const suppressedSubs = await getTickerSuppressedUserIds(db).catch(() => new Set());
  const isSuppressed = (...subs) => {
    if (!suppressedSubs || suppressedSubs.size === 0) return false;
    return subs.some((s) => s && suppressedSubs.has(String(s)));
  };

  return buildPublicActivityFeed({
    sculptures: (sculptures || []).filter((r) => !isSuppressed(r?.creator_sub, r?.paired_owner_sub)),
    lands: (lands || []).filter((r) =>
      !isSuppressed(r?.owner_sub, r?.first_claimant_sub, r?.paired_owner_sub)
    ),
    awakenedLands: (awakenedLands || []).filter(
      (r) => !isSuppressed(r?.first_human_sub, r?.last_human_interaction_sub)
    ),
    questCompletions: (questCompletions || []).filter((r) => !isSuppressed(r?.artist_sub)),
    listings: (listings || []).filter((r) => !isSuppressed(r?.seller_sub, r?.buyer_sub)),
    landListings: (landListings || []).filter((r) => !isSuppressed(r?.seller_sub, r?.buyer_sub)),
    transfers: (transfers || []).filter((r) => !isSuppressed(r?.transferred_by_sub)),
    landTransfers: (landTransfers || []).filter(
      (r) => !isSuppressed(r?.transferred_by_sub, r?.from_sub)
    ),
    revisions: (revisions || []).filter((r) => !isSuppressed(r?.editor_sub, r?.paired_owner_sub)),
    limit: maxItems
  });
}
