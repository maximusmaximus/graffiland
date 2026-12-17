import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import {
  annotateLocationResultWithRegionStats,
  buildLocalRegionSearchCandidates,
  buildRegionAppUrl,
  buildRegionDisplayTitle,
  buildRegionOgImageUrl,
  buildRegionOgShareUrl,
  buildRegionQueryString,
  dedupeLocationSubtitle,
  expandAreaSearchQuery,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  isAreaLikeSearchQuery,
  isAreaSearchCategory,
  isShareableLocationResult,
  matchesSearchToken,
  normalizeRegionSpec,
  parseRegionFromSearchParams,
  resolveUsStateInfo
} from '../../../shared/regionShare.mjs';
import { API_BASE } from './api.js';
import {
  resolveActorAttribution,
  resolveSafeUserAvatar
} from '../../../shared/userDisplay.mjs';

export {
  annotateLocationResultWithRegionStats,
  buildLocalRegionSearchCandidates,
  buildRegionDisplayTitle,
  dedupeLocationSubtitle,
  filterParcelsAndObjectsInRegion,
  formatLocationCategoryBadge,
  isAreaLikeSearchQuery,
  isAreaSearchCategory,
  isShareableLocationResult,
  normalizeRegionSpec,
  parseRegionFromSearchParams
};

/**
 * Formats a concise availability counter string for a region/area search row or HUD card.
 */
export function formatRegionCountsLabel(landCount, artworkCount) {
  const lc = Number(landCount);
  const ac = Number(artworkCount);
  if (!Number.isFinite(lc)) return '';
  if (lc <= 0) return 'Open area · 0 lands yet';
  const landPart = `${lc} ${lc === 1 ? 'land' : 'lands'}`;
  const artPart = Number.isFinite(ac) && ac > 0 ? ` · ${ac} ${ac === 1 ? 'art' : 'arts'}` : '';
  return `${landPart}${artPart}`;
}

/**
 * Builds the canonical `ShareHubModal` payload for any searched or active geographic region
 * (city, town, county, state, neighborhood, ZIP, or location), including its live isometric
 * 1200x630 PNG OG preview URL, crawler `/share/region` URL, and region land/artwork stats.
 */
export function buildRegionShareHubPayload(rawItemOrSpec, parcels = [], sculptures = [], { apiBase = API_BASE } = {}) {
  if (!rawItemOrSpec || typeof rawItemOrSpec !== 'object') return null;
  const spec = normalizeRegionSpec({
    ...rawItemOrSpec,
    name: rawItemOrSpec.displayTitle || buildRegionDisplayTitle(rawItemOrSpec) || rawItemOrSpec.name || rawItemOrSpec.label
  });
  if (!spec) return null;
  const match = filterParcelsAndObjectsInRegion({
    parcels: Array.isArray(parcels) ? parcels : [],
    sculptures: Array.isArray(sculptures) ? sculptures : [],
    region: spec,
    maxFeaturedLands: 12,
    maxObjectsPerLand: 4
  });
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const cleanApi = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const version = match.contentSig;
  const shareUrl = buildRegionOgShareUrl(spec, { apiOrigin: cleanApi, version });
  const previewImageUrl = buildRegionOgImageUrl(spec, { apiOrigin: cleanApi, version });
  const directUrl = buildRegionAppUrl(spec, { origin: fallbackOrigin, pathname: '/' });
  const countsLabel = formatRegionCountsLabel(match.totalLands, match.totalArtworks);
  const subtitle = [spec.subtitle, countsLabel].filter(Boolean).join(' · ');

  return {
    spec,
    match,
    payload: {
      kind: 'region',
      title: spec.name,
      subtitle,
      areaLabel: spec.areaLabel,
      landCount: match.totalLands,
      artworkCount: match.totalArtworks,
      region: spec,
      version,
      shareUrl,
      directUrl,
      previewImageUrl
    }
  };
}

/**
 * Softly updates `window.location.search` to mirror the active selected geographic region
 * (or strips stale region parameters when cleared) without causing a navigation reload.
 */
export function syncRegionUrlParams(regionSpec = null) {
  if (typeof window === 'undefined' || !window.history?.replaceState) return;
  try {
    const u = new URL(window.location.href);
    for (const k of ['region', 'area', 'kind', 'sub', 'subtitle', 'bbox']) {
      u.searchParams.delete(k);
    }
    const norm = regionSpec ? normalizeRegionSpec(regionSpec) : null;
    if (norm) {
      for (const k of ['parcel', 'land', 'p', 'l', 'sculpture', 's', 'slug', 'lat', 'lng']) {
        u.searchParams.delete(k);
      }
      const qs = new URLSearchParams(buildRegionQueryString(norm));
      qs.forEach((v, k) => u.searchParams.set(k, v));
    } else if (!u.searchParams.has('draft') && !u.searchParams.has('parcel')) {
      u.searchParams.delete('lat');
      u.searchParams.delete('lng');
    }
    window.history.replaceState(window.history.state, '', u.toString());
  } catch {
    // ignore restricted browser history states
  }
}

export function readInitialRegionDeepLink() {
  if (typeof window === 'undefined') return null;
  try {
    const sp = new URLSearchParams(window.location.search || '');
    if (
      sp.get('parcel') ||
      sp.get('land') ||
      sp.get('p') ||
      sp.get('l') ||
      sp.get('sculpture') ||
      sp.get('s')
    ) {
      return null;
    }
    return parseRegionFromSearchParams(sp);
  } catch {
    return null;
  }
}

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
 * Resolves the public, privacy-safe creator attribution for a 3D artwork / sculpture
 * or sculpture search result item. Respects paired AI-agent `showAgentName` privacy rules
 * and never exposes emails, internal subs, raw Google names, or Gmail avatars.
 */
export function resolveSculptureCreatorInfo(source) {
  if (!source || typeof source !== 'object') {
    return {
      displayHandle: '',
      ownerUsername: '',
      avatarImage: '',
      isAiPlaced: false,
      showAgentName: false,
      agentName: ''
    };
  }

  const sc = source.sculpture && typeof source.sculpture === 'object' ? source.sculpture : source;
  const directHandle =
    cleanPublicHandle(source.creatorUsername || source.ownerUsername) ||
    cleanPublicHandle(sc.creatorUsername || sc.creator_username) ||
    cleanPublicHandle(sc.collaboratorUsername || sc.collaborator_username) ||
    cleanPublicHandle(sc.ownerUsername || sc.owner_username) ||
    cleanAtPrefixedName(source.creatorHandle) ||
    cleanAtPrefixedName(sc.collaboratorHandle || sc.creatorName);

  const isAiFlag = Boolean(source.isAiPlaced || sc.isAiPlaced || sc.is_ai_placed || sc.isAgent);
  const showAgentPref = Boolean(source.showAgentName || sc.showAgentName || sc.show_agent_name);
  const rawAgentName = String(source.agentName || sc.agentName || sc.agent_name || '').trim();

  const attr = resolveActorAttribution(
    {
      username: directHandle ? directHandle.slice(1) : '',
      creatorUsername: sc.creatorUsername || sc.creator_username || '',
      collaboratorUsername: sc.collaboratorUsername || sc.collaborator_username || '',
      collaboratorHandle: sc.collaboratorHandle || '',
      creatorName: sc.creatorName || '',
      isAiPlaced: isAiFlag,
      showAgentName: showAgentPref,
      showAgentNames: showAgentPref,
      agentName: rawAgentName,
      email: sc.creatorEmail || sc.email || ''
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
      sc.creatorAvatar ||
      sc.creator_avatar ||
      sc.collaboratorAvatar ||
      sc.avatarImage ||
      ''
  );

  return {
    displayHandle,
    ownerUsername: bareOwner,
    avatarImage,
    isAiPlaced: Boolean(attr.isAiPlaced || isAiFlag),
    showAgentName: Boolean(attr.showAgentName),
    agentName: attr.showAgentName ? attr.agentName || '' : ''
  };
}

function resolveSculptureCoords(sculpture, parentParcel = null) {
  const lat = Number(
    sculpture?.lat ??
      sculpture?.latitude ??
      sculpture?.anchor?.lat ??
      sculpture?.location?.lat
  );
  const lng = Number(
    sculpture?.lng ??
      sculpture?.lon ??
      sculpture?.longitude ??
      sculpture?.anchor?.lng ??
      sculpture?.location?.lng
  );
  if (Number.isFinite(lat) && Number.isFinite(lng) && !(lat === 0 && lng === 0)) {
    return { lat, lng };
  }
  return parentParcel ? resolveCoords(parentParcel) : null;
}

/**
 * Matches visible 3D artworks / sculptures locally for instant search dropdown items
 * (title, description, public creator `@username`, parent land name, place name, or parcel ID).
 */
export function matchSculpturesLocally(
  sculptures = [],
  { query = '', parcels = [], bias = null, limit = 3 } = {}
) {
  const q = String(query || '').trim();
  const qLower = q.toLowerCase();
  const qNoAt = qLower.replace(/^@+/, '');
  if (qLower.length < 2 || !Array.isArray(sculptures) || sculptures.length === 0) return [];

  const maxResults = Math.max(1, Math.min(20, Number(limit) || 3));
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

  const parcelById = new Map();
  for (const p of parcels || []) {
    const pid = String(p?.parcelId || '').trim().toUpperCase();
    if (pid) parcelById.set(pid, p);
  }

  const tokens = qLower
    .split(/[^a-z0-9@_-]+/)
    .map((t) => t.replace(/^@+/, ''))
    .filter((t) => t.length >= 2 && !['art', 'the', 'and', 'near'].includes(t));

  const scored = [];
  for (const sc of sculptures) {
    if (!sc || typeof sc !== 'object' || sc.hidden) continue;
    const scId = String(sc.id || '').trim();
    const title = String(sc.title || '').trim();
    if (!scId || !title) continue;

    const parcelId = String(sc.parcelId || '').trim().toUpperCase();
    const parentParcel = parcelId ? parcelById.get(parcelId) || null : null;
    const coords = resolveSculptureCoords(sc, parentParcel);
    if (!coords) continue;

    const landName = parentParcel
      ? resolveLandDisplayName(parentParcel, { defaultName: parentParcel.displayName || parcelId })
      : String(sc.landName || sc.placeName || '').trim();
    const description = String(sc.description || '').trim();
    const placeName = String(sc.placeName || '').trim();
    const creator = resolveSculptureCreatorInfo(sc);

    const titleLower = title.toLowerCase();
    const descLower = description.toLowerCase();
    const landLower = landName.toLowerCase();
    const placeLower = placeName.toLowerCase();
    const pidLower = parcelId.toLowerCase();
    const creatorBare = creator.ownerUsername.toLowerCase();
    const agentBare = creator.showAgentName ? creator.agentName.toLowerCase() : '';
    const creatorTerms = [creatorBare, agentBare].filter(Boolean);

    let score = 0;
    if (titleLower === qLower) score = 169;
    else if (titleLower.startsWith(qLower)) score = 147;
    else if (qNoAt.length >= 2 && creatorTerms.some((t) => t === qNoAt)) score = 136;
    else if (titleLower.includes(qLower)) score = 131;
    else if (qNoAt.length >= 2 && creatorTerms.some((t) => t.startsWith(qNoAt))) score = 120;
    else if (descLower && descLower.includes(qLower)) score = 102;
    else if (qNoAt.length >= 2 && creatorTerms.some((t) => t.includes(qNoAt))) score = 100;
    else if (tokens.length > 1) {
      const hay = `${titleLower} ${creatorTerms.join(' ')} ${landLower} ${placeLower} ${pidLower} ${descLower}`;
      let hits = 0;
      for (const tok of tokens) {
        const stateInfo = tok.length === 2 ? resolveUsStateInfo(tok) : null;
        if (
          matchesSearchToken(hay, tok) ||
          (stateInfo && placeLower && matchesSearchToken(placeLower, stateInfo.name.toLowerCase()))
        ) {
          hits += 1;
        }
      }
      if (hits === tokens.length) score = 106 + Math.min(16, hits * 3);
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

    const subParts = [
      creator.displayHandle,
      landName ? `on ${landName}` : '',
      parcelId && (!landName || landName.toUpperCase() !== parcelId) ? parcelId : ''
    ].filter(Boolean);

    scored.push({
      id: `art-${scId}`,
      sculptureId: scId,
      sculpture: sc,
      label: title,
      subtitle: subParts.join(' · '),
      category: 'art',
      isSculpture: true,
      isVirtualLand: false,
      parcelId,
      parcel: parentParcel,
      lat: Number(coords.lat.toFixed(6)),
      lng: Number(coords.lng.toFixed(6)),
      creatorUsername: creator.ownerUsername,
      ownerUsername: creator.ownerUsername,
      creatorHandle: creator.displayHandle,
      creatorAvatar: creator.avatarImage,
      isAiPlaced: creator.isAiPlaced,
      showAgentName: creator.showAgentName,
      agentName: creator.agentName,
      distanceMeters,
      source: 'sculpture',
      _score: score
    });
  }

  scored.sort((a, b) => b._score - a._score);
  return scored.slice(0, maxResults);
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

  // Build quick map of visible sculpture titles & place names by parcelId
  const artTitlesByPid = new Map();
  const placeHintsByPid = new Map();
  for (const sc of sculptures || []) {
    if (!sc || sc.hidden) continue;
    const pid = String(sc.parcelId || '').toUpperCase();
    if (!pid) continue;
    const title = String(sc.title || '').trim();
    if (title) {
      const arr = artTitlesByPid.get(pid) || [];
      arr.push(title);
      artTitlesByPid.set(pid, arr);
    }
    const pn = String(sc.placeName || sc.place_name || '').trim();
    if (pn) {
      const pArr = placeHintsByPid.get(pid) || [];
      if (!pArr.includes(pn)) pArr.push(pn);
      placeHintsByPid.set(pid, pArr);
    }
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
    const placeLower = [parcel.placeName || parcel.place_name || '', ...(placeHintsByPid.get(parcelId) || [])]
      .filter(Boolean)
      .join(' · ')
      .toLowerCase();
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
      const hay = `${nameLower} ${pidLower} ${ownerSearchTerms.join(' ')} ${placeLower} ${descLower} ${artsLower}`;
      let hits = 0;
      for (const tok of tokens) {
        const stateInfo = tok.length === 2 ? resolveUsStateInfo(tok) : null;
        if (
          matchesSearchToken(hay, tok) ||
          (stateInfo && placeLower && matchesSearchToken(placeLower, stateInfo.name.toLowerCase()))
        ) {
          hits += 1;
        }
      }
      if (hits === tokens.length) score = 108 + Math.min(18, hits * 4);
      else if (hits > 0 && tokens.length >= 3 && hits / tokens.length >= 0.6) {
        score = 88 + (hits / tokens.length) * 16;
      } else if (hits > 0 && tokens.length === 2 && matchesSearchToken(nameLower, tokens[0]) && isAreaLikeSearchQuery(q)) {
        score = 94;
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
 * Merges instant local Land & 3D Artwork results with remote backend (Google Maps + DB land) results,
 * deduplicating Lands by `parcelId` and Artworks by `sculptureId` while backfilling missing creator
 * attribution from whichever entry provides it and keeping top SPRAY.LAND hits prioritized.
 */
export function mergeLandAndLocationResults(
  localLands = [],
  remoteResults = [],
  maxTotal = 8,
  localSculptures = [],
  options = {}
) {
  const { query = '', localRegions = [], parcels = [], sculptures = [] } = options || {};
  const seenLandById = new Map();
  const seenArtById = new Map();
  const lands = [];
  const arts = [];
  const places = [];
  const areaFamily = (cat = '') => (String(cat || '').toLowerCase() === 'town' ? 'city' : String(cat || '').toLowerCase());

  const pushPlace = (rawItem) => {
    const item =
      parcels.length > 0 || isShareableLocationResult(rawItem)
        ? annotateLocationResultWithRegionStats(rawItem, parcels, sculptures)
        : rawItem;
    const labelKey = String(item.label || '').trim().toLowerCase();
    const fam = areaFamily(item.category);
    const dupIdx = places.findIndex((kept) => {
      if (item.placeId && kept.placeId && item.placeId === kept.placeId) return true;
      if (item.id && kept.id && item.id === kept.id) return true;
      if (!labelKey || String(kept.label || '').trim().toLowerCase() !== labelKey) return false;
      if (isAreaSearchCategory(kept.category) && isAreaSearchCategory(item.category) && areaFamily(kept.category) === fam) {
        const kLat = Number(kept.lat);
        const kLng = Number(kept.lng);
        const iLat = Number(item.lat);
        const iLng = Number(item.lng);
        if (Number.isFinite(kLat) && Number.isFinite(kLng) && Number.isFinite(iLat) && Number.isFinite(iLng)) {
          const maxDist = kept.category === 'state' ? 350000 : kept.category === 'county' ? 80000 : 25000;
          return haversineMetersClient(kLat, kLng, iLat, iLng) <= maxDist;
        }
        return true;
      }
      return false;
    });
    if (dupIdx >= 0) {
      const kept = places[dupIdx];
      const county = kept.county || item.county || '';
      const state = kept.state || item.state || '';
      const mergedSub =
        county && !String(kept.subtitle || '').toLowerCase().includes(county.toLowerCase())
          ? dedupeLocationSubtitle([county, state, kept.subtitle], {
              label: kept.label,
              fallback: kept.subtitle,
              maxParts: 3
            })
          : kept.subtitle || item.subtitle || '';
      places[dupIdx] = {
        ...kept,
        source:
          kept.source === 'sprayland-region' && item.source && item.source !== 'sprayland-region' && item.viewport
            ? item.source
            : kept.source,
        subtitle: mergedSub,
        city: kept.city || item.city || undefined,
        county: county || undefined,
        state: state || undefined,
        stateCode: kept.stateCode || item.stateCode || undefined,
        country: kept.country || item.country || undefined,
        viewport: (kept.source !== 'sprayland-region' ? kept.viewport : null) || item.viewport || kept.viewport || undefined,
        landCount: Math.max(
          Number.isFinite(Number(kept.landCount)) ? Number(kept.landCount) : -1,
          Number.isFinite(Number(item.landCount)) ? Number(item.landCount) : -1
        ) >= 0
          ? Math.max(Number(kept.landCount) || 0, Number(item.landCount) || 0)
          : null,
        sculptureCount: Math.max(
          Number.isFinite(Number(kept.sculptureCount)) ? Number(kept.sculptureCount) : -1,
          Number.isFinite(Number(item.sculptureCount)) ? Number(item.sculptureCount) : -1
        ) >= 0
          ? Math.max(Number(kept.sculptureCount) || 0, Number(item.sculptureCount) || 0)
          : null,
        featuredLandNames:
          kept.featuredLandNames?.length > 0 ? kept.featuredLandNames : item.featuredLandNames || []
      };
      return;
    }
    places.push(item);
  };

  for (const item of [...(localLands || []), ...(localSculptures || []), ...(remoteResults || []), ...(localRegions || [])]) {
    if (!item) continue;
    const isLand = Boolean(item.isVirtualLand || item.category === 'land');
    const isArt = Boolean(!isLand && (item.isSculpture || item.category === 'art'));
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
    } else if (isArt) {
      const sid = String(item.sculptureId || item.sculpture?.id || item.id || '').trim();
      if (sid && seenArtById.has(sid)) {
        const idx = seenArtById.get(sid);
        const existing = arts[idx];
        const existingCreator = resolveSculptureCreatorInfo(existing);
        const incomingCreator = resolveSculptureCreatorInfo(item);
        if (!existingCreator.displayHandle && incomingCreator.displayHandle) {
          const prevSub = String(existing.subtitle || '').trim();
          arts[idx] = {
            ...existing,
            creatorUsername: incomingCreator.ownerUsername || existing.creatorUsername || '',
            ownerUsername: incomingCreator.ownerUsername || existing.ownerUsername || '',
            creatorHandle: incomingCreator.displayHandle,
            creatorAvatar: existing.creatorAvatar || incomingCreator.avatarImage || '',
            isAiPlaced: Boolean(existing.isAiPlaced || incomingCreator.isAiPlaced),
            showAgentName: Boolean(existing.showAgentName || incomingCreator.showAgentName),
            agentName: existing.agentName || incomingCreator.agentName || '',
            subtitle: prevSub
              ? `${incomingCreator.displayHandle} · ${prevSub}`
              : incomingCreator.displayHandle
          };
        }
        continue;
      }
      if (sid) seenArtById.set(sid, arts.length);
      arts.push(item);
    } else {
      pushPlace(item);
    }
  }

  const keptLands = lands.slice(0, Math.min(arts.length > 0 ? 3 : 4, maxTotal));
  const keptArts = arts.slice(0, Math.min(3, maxTotal));
  const combinedSpray = [...keptLands, ...keptArts].sort(
    (a, b) => Number(b._score || b._rank || 0) - Number(a._score || a._rank || 0)
  );

  if (query && isAreaLikeSearchQuery(query)) {
    const reqState = expandAreaSearchQuery(query).stateAbbr.toUpperCase();
    const matchesReqState = (p) => {
      if (!reqState) return true;
      const pState = String(p.stateCode || resolveUsStateInfo(p.state || '')?.abbr || '').toUpperCase();
      return pState === reqState;
    };
    const primaryAreas = places.filter((p) => isAreaSearchCategory(p.category) && matchesReqState(p));
    const secondaryAreas = places.filter((p) => isAreaSearchCategory(p.category) && !matchesReqState(p));
    const otherPlaces = places.filter((p) => !isAreaSearchCategory(p.category));
    const topAreas = primaryAreas.slice(0, Math.min(3, maxTotal));
    return [
      ...topAreas,
      ...combinedSpray,
      ...primaryAreas.slice(topAreas.length),
      ...otherPlaces,
      ...secondaryAreas
    ].slice(0, maxTotal);
  }

  const spraySlice = combinedSpray.slice(
    0,
    Math.min(places.length > 0 ? (arts.length > 0 ? 5 : 4) : maxTotal, maxTotal)
  );
  const remaining = Math.max(0, maxTotal - spraySlice.length);
  return [...spraySlice, ...places.slice(0, remaining)];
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
    land?.placeName,
    land?.place_name,
    land?.city,
    land?.county,
    land?.state,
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
  if (c === 'country') return 4.2;
  if (c === 'state') return 6.4;
  if (c === 'region') return 8.2;
  if (c === 'county') return 10.2;
  if (c === 'city') return 12.6;
  if (c === 'town') return 13.2;
  if (c === 'postal') return 13.6;
  if (c === 'neighborhood') return 15.2;
  if (c === 'landmark') return 16.8;
  if (c === 'land' || c === 'parcel') return 18.0;
  return 17.8;
}

/**
 * Computes unobstructed MapLibre camera padding for the Desktop big map preview area
 * so searched lands, sculptures, and geographic regions never clip behind the top search
 * toolbar or get hidden behind the top-left active region card.
 */
export function computeDesktopMapFocusPadding({
  viewportWidth = 840,
  viewportHeight = 600,
  activeRegionCardOpen = false
} = {}) {
  const vw = Math.max(240, Number(viewportWidth) || 840);
  const vh = Math.max(200, Number(viewportHeight) || 600);
  if (activeRegionCardOpen) {
    const leftClear = vw >= 760 ? Math.min(350, Math.round(vw * 0.38)) : Math.min(48, Math.round(vw * 0.1));
    return {
      top: Math.min(96, Math.round(vh * 0.18)),
      bottom: Math.min(64, Math.round(vh * 0.12)),
      left: leftClear,
      right: Math.min(48, Math.round(vw * 0.08))
    };
  }
  return {
    top: Math.min(76, Math.round(vh * 0.14)),
    bottom: Math.min(44, Math.round(vh * 0.09)),
    left: Math.min(28, Math.round(vw * 0.05)),
    right: Math.min(28, Math.round(vw * 0.05))
  };
}

/**
 * Returns true when a search result is an exact case-insensitive Land or Sculpture match
 * for the submitted query so pressing Find/Enter jumps straight to it even when remote
 * geocoders append unrelated place suggestions.
 */
export function isExactSearchItemMatch(item, rawQuery = '') {
  if (!item || typeof item !== 'object') return false;
  const q = String(rawQuery || '').trim().toLowerCase();
  if (q.length < 2) return false;
  const isLand = Boolean(item.isVirtualLand || item.category === 'land');
  const isArt = Boolean(!isLand && (item.isSculpture || item.category === 'art'));
  if (!isLand && !isArt) return false;
  const label = String(item.label || '').trim().toLowerCase();
  const parcelId = String(item.parcelId || '').trim().toLowerCase();
  return label === q || Boolean(parcelId && parcelId === q);
}

/**
 * Builds a minimal navigable Land parcel object from a remote Land search result when
 * the parcel is not yet in the client's local `parcels` cache (e.g. newly minted or stale tab).
 */
export function buildFallbackParcelFromSearchItem(item) {
  if (!item || typeof item !== 'object') return null;
  const parcelId = String(item.parcelId || '').trim().toUpperCase();
  const lat = Number(item.lat);
  const lng = Number(item.lng);
  if (!parcelId && (!Number.isFinite(lat) || !Number.isFinite(lng))) return null;
  const title = String(item.label || parcelId || 'Land').trim();
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
  return {
    parcelId,
    customName: title,
    displayName: title,
    ownerUsername: String(item.ownerUsername || '').trim(),
    sculptureCount: Math.max(0, Number(item.sculptureCount || 0)),
    ...(hasCoords ? { centerLat: lat, centerLng: lng, lat, lng } : {}),
    isStubFromSearch: true
  };
}

/**
 * Builds a minimal navigable Sculpture object from a search result when the sculpture is
 * not yet in the client's local `sculptures` cache.
 */
export function buildFallbackSculptureFromSearchItem(item) {
  if (!item || typeof item !== 'object') return null;
  const id = String(item.sculptureId || item.sculpture?.id || '').trim();
  const parcelId = String(item.parcelId || '').trim().toUpperCase();
  const lat = Number(item.lat);
  const lng = Number(item.lng);
  if (!id && !parcelId) return null;
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng);
  return {
    id,
    parcelId,
    title: String(item.label || 'Artwork').trim(),
    creatorUsername: String(item.creatorUsername || item.ownerUsername || '').trim(),
    ...(hasCoords ? { lat, lng } : {}),
    isStubFromSearch: true
  };
}
