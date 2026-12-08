import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  resolveActorAttribution,
  resolveSafeUserAvatar
} from '../../../shared/userDisplay.mjs';

function haversineMetersClient(lat1, lng1, lat2, lng2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) * Math.sin(dLat / 2) +
    Math.cos(toRad(lat1)) *
      Math.cos(toRad(lat2)) *
      Math.sin(dLng / 2) *
      Math.sin(dLng / 2);
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function resolveCoords(parcel) {
  const lat = Number(
    parcel?.volume?.centerLat ??
      parcel?.centerLat ??
      parcel?.bounds?.center?.[0] ??
      parcel?.lat
  );
  const lng = Number(
    parcel?.volume?.centerLng ??
      parcel?.centerLng ??
      parcel?.bounds?.center?.[1] ??
      parcel?.lng
  );
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng };
}

function cleanPublicHandle(raw = '') {
  const s = String(raw || '')
    .trim()
    .replace(/^@+/, '');
  if (!s || s.includes('@') || /\s/.test(s)) return '';
  if (!/^[a-zA-Z0-9_.-]{2,32}$/.test(s)) return '';
  return `@${s}`;
}

function cleanAtPrefixedName(raw = '') {
  const s = String(raw || '').trim();
  if (!s.startsWith('@')) return '';
  return cleanPublicHandle(s);
}

/**
 * Resolves the public, privacy-safe creator/owner attribution for a Land parcel or search result.
 * Supports `/api/lands` fields (`stewardUsername`, `firstClaimantUsername`, `collaboratorUsername`),
 * curation/geocode fields (`ownerUsername`, `owner_username`), and paired AI-agent settings
 * (`isAiPlaced`, `showAgentName`, `agentName`). Never leaks emails, `ownerSub`, or raw Google names.
 */
export function resolveLandCreatorInfo(source) {
  if (!source || typeof source !== 'object') {
    return {
      displayHandle: '',
      ownerUsername: '',
      firstClaimantUsername: '',
      avatarImage: '',
      isAiPlaced: false,
      showAgentName: false,
      agentName: ''
    };
  }

  const p = source.parcel && typeof source.parcel === 'object' ? source.parcel : source;
  const directHandle =
    cleanPublicHandle(source.ownerUsername || source.owner_username) ||
    cleanPublicHandle(p.ownerUsername || p.owner_username) ||
    cleanPublicHandle(p.curation?.ownerUsername || p.curation?.owner_username) ||
    cleanPublicHandle(p.stewardUsername || p.steward_username) ||
    cleanPublicHandle(p.collaboratorUsername || p.collaborator_username) ||
    cleanPublicHandle(p.firstClaimantUsername || p.first_claimant_username) ||
    cleanPublicHandle(p.creatorUsername || p.creator_username) ||
    cleanAtPrefixedName(source.creatorHandle) ||
    cleanAtPrefixedName(p.collaboratorHandle || p.stewardName || p.firstClaimantName);

  const firstClaimantHandle =
    cleanPublicHandle(p.firstClaimantUsername || p.first_claimant_username) ||
    cleanAtPrefixedName(p.firstClaimantName);

  const isAiFlag = Boolean(
    source.isAiPlaced ||
      p.isAiPlaced ||
      p.is_ai_placed ||
      String(p.stewardType || p.steward_type || '').toLowerCase() === 'agent'
  );
  const showAgentPref = Boolean(source.showAgentName || p.showAgentName || p.show_agent_name);
  const rawAgentName = String(source.agentName || p.agentName || p.agent_name || '').trim();

  const attr = resolveActorAttribution(
    {
      username: directHandle ? directHandle.slice(1) : '',
      stewardUsername: p.stewardUsername || p.steward_username || '',
      collaboratorUsername: p.collaboratorUsername || p.collaborator_username || '',
      collaboratorHandle: p.collaboratorHandle || '',
      stewardName: p.stewardName || '',
      stewardType: p.stewardType || p.steward_type || '',
      isAiPlaced: isAiFlag,
      showAgentName: showAgentPref,
      showAgentNames: showAgentPref,
      agentName: rawAgentName,
      ownerEmail: p.ownerEmail || p.email || ''
    },
    { fallback: '', includeAt: true }
  );

  const bareOwner = attr.primaryUsername || (directHandle ? directHandle.slice(1) : '');
  const displayHandle = attr.showAgentName && attr.agentName
    ? attr.agentName
    : bareOwner
    ? `@${bareOwner}`
    : isAiFlag
    ? 'AI Agent'
    : '';

  const avatarImage = resolveSafeUserAvatar(
    source.creatorAvatar ||
      p.stewardAvatar ||
      p.firstClaimantAvatar ||
      p.ownerAvatar ||
      p.collaboratorAvatar ||
      p.avatarImage ||
      ''
  );

  return {
    displayHandle,
    ownerUsername: bareOwner,
    firstClaimantUsername: firstClaimantHandle ? firstClaimantHandle.slice(1) : '',
    avatarImage,
    isAiPlaced: Boolean(attr.isAiPlaced || isAiFlag),
    showAgentName: Boolean(attr.showAgentName),
    agentName: attr.showAgentName ? attr.agentName || '' : ''
  };
}

/**
 * Strips a duplicate `@handle` or agent label from a `·`-delimited subtitle when the
 * UI renders the creator as a dedicated inline `UserHandleBadge`.
 */
export function formatSearchItemMetaSubtitle(subtitle = '', creatorHandle = '') {
  const raw = String(subtitle || '').trim();
  if (!raw) return '';
  const target = String(creatorHandle || '').trim().toLowerCase();
  if (!target) return raw;
  const targetBare = target.replace(/^@+/, '');
  const parts = raw
    .split(/\s*·\s*/)
    .map((s) => s.trim())
    .filter(Boolean);
  const filtered = parts.filter((part, idx) => {
    if (idx !== 0 && idx !== parts.length - 1) return true;
    const pLower = part.toLowerCase();
    return pLower !== target && pLower !== `@${targetBare}`;
  });
  return filtered.join(' · ');
}

/**
 * Matches Lands locally on the client for instant zero-latency search results
 * (land custom name, display name, parcel ID, description, public @owner handle, or artworks on that land).
 */
export function matchVirtualLandsLocally(
  parcels = [],
  { query = '', sculptures = [], bias = null, limit = 5 } = {}
) {
  const q = String(query || '').trim();
  const qLower = q.toLowerCase();
  const qNoAt = qLower.replace(/^@+/, '');
  if (qLower.length < 2 || !Array.isArray(parcels) || parcels.length === 0) return [];

  const maxResults = Math.max(1, Math.min(20, Number(limit) || 5));
  const hasBias =
    bias != null &&
    bias.lat !== null &&
    bias.lat !== undefined &&
    bias.lat !== '' &&
    bias.lng !== null &&
    bias.lng !== undefined &&
    bias.lng !== '' &&
    Number.isFinite(Number(bias.lat)) &&
    Number.isFinite(Number(bias.lng));
  const bLat = hasBias ? Number(bias.lat) : NaN;
  const bLng = hasBias ? Number(bias.lng) : NaN;

  // Build quick map of visible sculpture titles by parcelId
  const artTitlesByPid = new Map();
  for (const sc of sculptures || []) {
    if (!sc || sc.hidden) continue;
    const pid = String(sc.parcelId || '').toUpperCase();
    const title = String(sc.title || '').trim();
    if (!pid || !title) continue;
    const arr = artTitlesByPid.get(pid) || [];
    arr.push(title);
    artTitlesByPid.set(pid, arr);
  }

  const tokens = qLower
    .split(/[^a-z0-9@_-]+/)
    .map((t) => t.replace(/^@+/, ''))
    .filter((t) => t.length >= 2 && !['land', 'the', 'and', 'near'].includes(t));

  const scored = [];
  for (const parcel of parcels) {
    if (!parcel || typeof parcel !== 'object') continue;
    const parcelId = String(parcel.parcelId || '').trim().toUpperCase();
    if (!parcelId) continue;
    const coords = resolveCoords(parcel);
    if (!coords) continue;

    const displayName = resolveLandDisplayName(parcel, {
      defaultName: parcel.displayName || parcelId
    });
    const description = String(
      parcel.description || parcel.curation?.curationNote || parcel.curationNote || ''
    ).trim();
    const creator = resolveLandCreatorInfo(parcel);
    const ownerHandle = creator.displayHandle;
    const localArts =
      artTitlesByPid.get(parcelId) ||
      (Array.isArray(parcel.sculptures)
        ? parcel.sculptures.map((s) => String(s?.title || '').trim()).filter(Boolean)
        : []);
    const sculptureCount = Math.max(
      Number(parcel.sculptureCount || 0),
      localArts.length
    );

    const nameLower = displayName.toLowerCase();
    const pidLower = parcelId.toLowerCase();
    const descLower = description.toLowerCase();
    const ownerBare = creator.ownerUsername.toLowerCase();
    const claimantBare = creator.firstClaimantUsername.toLowerCase();
    const agentBare = creator.showAgentName ? creator.agentName.toLowerCase() : '';
    const ownerSearchTerms = [ownerBare, claimantBare, agentBare].filter(Boolean);
    const artsLower = localArts.join(' · ').toLowerCase();

    let score = 0;
    if (pidLower === qLower) score = 175;
    else if (nameLower === qLower) score = 170;
    else if (nameLower.startsWith(qLower)) score = 148;
    else if (pidLower.startsWith(qLower)) score = 140;
    else if (qNoAt.length >= 2 && ownerSearchTerms.some((t) => t === qNoAt)) score = 138;
    else if (qNoAt.length >= 2 && ownerSearchTerms.some((t) => t.startsWith(qNoAt))) score = 122;
    else if (nameLower.includes(qLower)) score = 132;
    else if (artsLower && artsLower.includes(qLower)) score = 116;
    else if (descLower && descLower.includes(qLower)) score = 104;
    else if (pidLower.includes(qLower)) score = 112;
    else if (qNoAt.length >= 2 && ownerSearchTerms.some((t) => t.includes(qNoAt))) score = 106;
    else if (tokens.length > 0) {
      const hay = `${nameLower} ${pidLower} ${ownerSearchTerms.join(' ')} ${descLower} ${artsLower}`;
      let hits = 0;
      for (const tok of tokens) {
        if (hay.includes(tok)) hits += 1;
      }
      if (hits === tokens.length) score = 108 + Math.min(18, hits * 4);
      else if (hits > 0 && hits / tokens.length >= 0.6) {
        score = 88 + (hits / tokens.length) * 16;
      }
    }

    if (score <= 0) continue;

    const distanceMeters = hasBias
      ? Math.round(haversineMetersClient(bLat, bLng, coords.lat, coords.lng))
      : null;
    if (hasBias && Number.isFinite(distanceMeters)) {
      if (distanceMeters <= 1500) score += 16;
      else if (distanceMeters <= 10000) score += 10;
      else if (distanceMeters <= 50000) score += 5;
    }

    const matchedArt =
      !nameLower.includes(qLower) && artsLower.includes(qLower)
        ? localArts.find((t) => t.toLowerCase().includes(qLower)) || ''
        : '';
    const subParts = [
      ownerHandle,
      sculptureCount > 0 ? `${sculptureCount} ${sculptureCount === 1 ? 'art' : 'arts'}` : 'Land',
      matchedArt
        ? `Has "${matchedArt.slice(0, 32)}"`
        : description
        ? description.slice(0, 56)
        : parcelId
    ].filter(Boolean);

    scored.push({
      id: `land-${parcelId}`,
      label: displayName,
      subtitle: subParts.join(' · '),
      category: 'land',
      isVirtualLand: true,
      parcelId,
      parcel,
      lat: Number(coords.lat.toFixed(6)),
      lng: Number(coords.lng.toFixed(6)),
      sculptureCount,
      ownerUsername: creator.ownerUsername,
      creatorHandle: creator.displayHandle,
      creatorAvatar: creator.avatarImage,
      isAiPlaced: creator.isAiPlaced,
      showAgentName: creator.showAgentName,
      agentName: creator.agentName,
      distanceMeters,
      source: 'virtual-land',
      _score: score
    });
  }

  scored.sort((a, b) => b._score - a._score);
  return scored.slice(0, maxResults);
}

/**
 * Merges instant local Land results with remote backend (Google Maps + DB land) results,
 * deduplicating Lands by `parcelId` while backfilling missing creator attribution from
 * whichever entry provides it and keeping top Land matches cleanly prioritized.
 */
export function mergeLandAndLocationResults(localLands = [], remoteResults = [], maxTotal = 8) {
  const seenLandById = new Map();
  const lands = [];
  const places = [];

  for (const item of [...(localLands || []), ...(remoteResults || [])]) {
    if (!item) continue;
    const isLand = Boolean(item.isVirtualLand || item.category === 'land');
    if (isLand) {
      const pid = String(item.parcelId || '').toUpperCase();
      if (pid && seenLandById.has(pid)) {
        const idx = seenLandById.get(pid);
        const existing = lands[idx];
        const existingCreator = resolveLandCreatorInfo(existing);
        const incomingCreator = resolveLandCreatorInfo(item);
        if (!existingCreator.displayHandle && incomingCreator.displayHandle) {
          const prevSub = String(existing.subtitle || '').trim();
          const hasHandleAlready = prevSub
            .toLowerCase()
            .includes(incomingCreator.displayHandle.toLowerCase());
          lands[idx] = {
            ...existing,
            ownerUsername: incomingCreator.ownerUsername || existing.ownerUsername || '',
            creatorHandle: incomingCreator.displayHandle,
            creatorAvatar: existing.creatorAvatar || incomingCreator.avatarImage || '',
            isAiPlaced: Boolean(existing.isAiPlaced || incomingCreator.isAiPlaced),
            showAgentName: Boolean(existing.showAgentName || incomingCreator.showAgentName),
            agentName: existing.agentName || incomingCreator.agentName || '',
            subtitle: prevSub
              ? hasHandleAlready
                ? prevSub
                : `${incomingCreator.displayHandle} · ${prevSub}`
              : incomingCreator.displayHandle
          };
        }
        continue;
      }
      if (pid) seenLandById.set(pid, lands.length);
      lands.push(item);
    } else {
      places.push(item);
    }
  }

  const keptLands = lands.slice(0, Math.min(4, maxTotal));
  const remaining = Math.max(0, maxTotal - keptLands.length);
  return [...keptLands, ...places.slice(0, remaining)];
}

/**
 * Predicate for filtering a Land card in Desktop sidebar / Mobile list views.
 */
export function matchesLandFilterQuery(land, rawQuery, liveName = '') {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const qNoAt = q.replace(/^@+/, '');
  const creator = resolveLandCreatorInfo(land);
  const parts = [
    liveName,
    land?.displayName,
    land?.customName,
    land?.curation?.customName,
    land?.parcelId,
    land?.geohash,
    land?.description,
    land?.curation?.curationNote,
    land?.ownerUsername,
    land?.curation?.ownerUsername,
    land?.stewardUsername,
    land?.firstClaimantUsername,
    land?.collaboratorUsername,
    creator.ownerUsername,
    creator.firstClaimantUsername,
    creator.showAgentName ? creator.agentName : '',
    ...(Array.isArray(land?.sculptures) ? land.sculptures.map((s) => s?.title || '') : [])
  ];
  const hay = parts.filter(Boolean).join(' ').toLowerCase();
  if (hay.includes(q) || (qNoAt && hay.includes(qNoAt))) return true;
  const tokens = q
    .split(/\s+/)
    .map((t) => t.replace(/^@+/, ''))
    .filter(Boolean);
  return tokens.length > 1 && tokens.every((tok) => hay.includes(tok));
}

/**
 * Predicate for filtering a Sculpture card in Desktop sidebar / Gallery views.
 */
export function matchesSculptureFilterQuery(sculpture, rawQuery, landName = '') {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const qNoAt = q.replace(/^@+/, '');
  const parts = [
    sculpture?.title,
    sculpture?.description,
    sculpture?.parcelId,
    sculpture?.placeName,
    sculpture?.creatorUsername,
    sculpture?.collaboratorUsername,
    sculpture?.showAgentName ? sculpture?.agentName : '',
    sculpture?.creatorName,
    landName
  ];
  const hay = parts.filter(Boolean).join(' ').toLowerCase();
  if (hay.includes(q) || (qNoAt && hay.includes(qNoAt))) return true;
  const tokens = q
    .split(/\s+/)
    .map((t) => t.replace(/^@+/, ''))
    .filter(Boolean);
  return tokens.length > 1 && tokens.every((tok) => hay.includes(tok));
}

/**
 * Picks an ideal MapLibre zoom level for a Google Maps / geocoder search category.
 */
export function resolveZoomForSearchCategory(category = '') {
  const c = String(category || '').toLowerCase();
  if (c === 'city') return 12.6;
  if (c === 'neighborhood') return 15.2;
  if (c === 'landmark') return 16.8;
  if (c === 'land' || c === 'parcel') return 18.0;
  return 17.8;
}
