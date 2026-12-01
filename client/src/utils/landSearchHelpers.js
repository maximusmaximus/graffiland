import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';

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
  if (!s || s.includes('@')) return '';
  return `@${s}`;
}

/**
 * Matches Virtual Lands locally on the client for instant zero-latency search results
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
    const ownerHandle = cleanPublicHandle(
      parcel.ownerUsername || parcel.curation?.ownerUsername || ''
    );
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
    const ownerBare = ownerHandle.replace(/^@+/, '').toLowerCase();
    const artsLower = localArts.join(' · ').toLowerCase();

    let score = 0;
    if (pidLower === qLower) score = 175;
    else if (nameLower === qLower) score = 170;
    else if (nameLower.startsWith(qLower)) score = 148;
    else if (pidLower.startsWith(qLower)) score = 140;
    else if (qNoAt.length >= 2 && ownerBare && ownerBare === qNoAt) score = 138;
    else if (qNoAt.length >= 2 && ownerBare && ownerBare.startsWith(qNoAt)) score = 122;
    else if (nameLower.includes(qLower)) score = 132;
    else if (artsLower && artsLower.includes(qLower)) score = 116;
    else if (descLower && descLower.includes(qLower)) score = 104;
    else if (pidLower.includes(qLower)) score = 112;
    else if (tokens.length > 0) {
      const hay = `${nameLower} ${pidLower} ${ownerBare} ${descLower} ${artsLower}`;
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
      sculptureCount > 0 ? `${sculptureCount} ${sculptureCount === 1 ? 'art' : 'arts'}` : 'Virtual Land',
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
      ownerUsername: ownerHandle ? ownerHandle.slice(1) : '',
      distanceMeters,
      source: 'virtual-land',
      _score: score
    });
  }

  scored.sort((a, b) => b._score - a._score);
  return scored.slice(0, maxResults);
}

/**
 * Merges instant local Virtual Land results with remote backend (Google Maps + DB land) results,
 * deduplicating Virtual Lands by `parcelId` while keeping top Virtual Land matches cleanly prioritized.
 */
export function mergeLandAndLocationResults(localLands = [], remoteResults = [], maxTotal = 8) {
  const seenLandIds = new Set();
  const lands = [];
  const places = [];

  for (const item of [...(localLands || []), ...(remoteResults || [])]) {
    if (!item) continue;
    const isLand = Boolean(item.isVirtualLand || item.category === 'land');
    if (isLand) {
      const pid = String(item.parcelId || '').toUpperCase();
      if (pid && seenLandIds.has(pid)) continue;
      if (pid) seenLandIds.add(pid);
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
 * Predicate for filtering a Virtual Land card in Desktop sidebar / Mobile list views.
 */
export function matchesLandFilterQuery(land, rawQuery, liveName = '') {
  const q = String(rawQuery || '').trim().toLowerCase();
  if (!q) return true;
  const qNoAt = q.replace(/^@+/, '');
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
