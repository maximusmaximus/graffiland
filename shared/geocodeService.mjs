import { decodeGeohashBounds, encodeGeohash, haversineMeters } from '../server/services/pol.mjs';
import {
  annotateLocationResultWithRegionStats,
  buildLocalRegionSearchCandidates,
  buildRegionDisplayTitle,
  dedupeLocationSubtitle,
  expandAreaSearchQuery,
  formatLocationCategoryBadge,
  isAreaLikeSearchQuery,
  isAreaSearchCategory,
  matchesSearchToken,
  normalizeNominatimBoundingBox,
  normalizePhotonExtent,
  normalizeRegionViewport,
  resolveUsStateInfo,
  synthesizeFallbackViewport
} from './regionShare.mjs';

const GOOGLE_PLACES_TEXT_SEARCH_URL = 'https://places.googleapis.com/v1/places:searchText';
const GOOGLE_PLACES_AUTOCOMPLETE_URL = 'https://places.googleapis.com/v1/places:autocomplete';
const GOOGLE_PLACES_DETAILS_BASE_URL = 'https://places.googleapis.com/v1/places/';
const GOOGLE_GEOCODE_URL = 'https://maps.googleapis.com/maps/api/geocode/json';

const GOOGLE_PLACES_FIELD_MASK =
  'places.id,places.displayName,places.formattedAddress,places.shortFormattedAddress,places.location,places.types,places.primaryType,places.viewport,places.addressComponents';
const GOOGLE_PLACE_DETAIL_FIELD_MASK =
  'id,displayName,formattedAddress,shortFormattedAddress,location,types,primaryType,viewport,addressComponents';

function normalizeCoordinateQuery(q) {
  const m = String(q || '')
    .trim()
    .match(/^(-?\d+(?:\.\d+)?)\s*[,\s]\s*(-?\d+(?:\.\d+)?)$/);
  if (!m) return null;
  const lat = Number(m[1]);
  const lng = Number(m[2]);
  if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -85 || lat > 85 || lng < -180 || lng > 180) {
    return null;
  }
  return { lat, lng };
}

const NON_INTERSECTION_VENUE_RE =
  /\b(museum|gallery|park|garden|gardens|zoo|aquarium|library|university|college|school|academy|institute|hospital|clinic|medical|center|centre|hall|theater|theatre|cinema|arena|stadium|auditorium|church|cathedral|temple|chapel|monastery|memorial|monument|historic|historical|landmark|forest|reserve|resort|hotel|motel|inn|lodge|spa|club|casino|brewery|winery|distillery|bakery|restaurant|grill|tavern|pub|bistro|diner|kitchen|steakhouse|deli|supermarket|farmers market|flea market|food market|meat market|fish market|night market|mini market|corner market|public market|grocery|pizza|cafe|coffee|bar|lounge|shop|store|boutique|salon|studio|office|bank|company|corp|corporation|inc|llc|associates|partners|foundation|society|association|department|agency|authority|service|services|supply|hardware|auto|motors|tire|repair|plumbing|heating|electric|law|dental|pharmacy|farm|ranch|vineyard|orchard|nursery|mining|mineral|science|history|arts|crafts|music|books|records|toys|pets|breakfast|wings|burgers|tacos|sushi|bbq|barbecue|wine|spirits|liquor|tobacco|furniture|feed|seed|hunting|fishing|camping|sports|fitness|health|wellness|fairgrounds|expo|convention|plaza|mall|apartments|suites|estates|tower|building|bridge|dam|lake|river|creek|falls|campground|airport|harbor|harbour|port|station|terminal)\b/i;

const STREET_TOKEN_RE =
  /\b(st|street|ave|avenue|blvd|boulevard|rd|road|dr|drive|ln|lane|way|ct|court|pl|place|pkwy|parkway|hwy|highway|fwy|freeway|cir|circle|ter|terrace|trl|trail|loop|row|alley|broadway|market|main|first|second|third|fourth|fifth|\d+(?:st|nd|rd|th))\b/i;

const OSM_NON_INTERSECTION_CATEGORIES = new Set([
  'tourism',
  'historic',
  'amenity',
  'shop',
  'leisure',
  'office',
  'building',
  'natural',
  'waterway',
  'landuse',
  'craft',
  'healthcare',
  'club'
]);

function looksLikeIntersection(q) {
  const s = String(q || '').trim();
  if (!s) return false;
  if (NON_INTERSECTION_VENUE_RE.test(s)) return false;
  if (/&|\s\/\s|\s@\s/.test(s)) return true;
  if (/\s(and|at)\s/i.test(s)) {
    const words = s.split(/\s+/).filter(Boolean);
    return STREET_TOKEN_RE.test(s) || words.length <= 4;
  }
  return false;
}

function extractGoogleAddressParts(components = []) {
  if (!Array.isArray(components) || components.length === 0) {
    return { city: '', county: '', state: '', stateCode: '', country: '' };
  }
  const pick = (...types) =>
    components.find((c) => Array.isArray(c?.types) && types.some((t) => c.types.includes(t))) || null;
  const longOf = (c) => String(c?.longText ?? c?.long_name ?? '').trim();
  const shortOf = (c) => String(c?.shortText ?? c?.short_name ?? '').trim();
  const cityComp = pick('locality', 'postal_town', 'administrative_area_level_3');
  const countyComp = pick('administrative_area_level_2');
  const stateComp = pick('administrative_area_level_1');
  const countryComp = pick('country');
  const state = longOf(stateComp) || shortOf(stateComp);
  const stateCode = shortOf(stateComp) || resolveUsStateInfo(state)?.abbr || '';
  return {
    city: longOf(cityComp),
    county: longOf(countyComp),
    state,
    stateCode,
    country: longOf(countryComp)
  };
}

function classifyOsmType(category = '', type = '', label = '', extraType = '') {
  const catLower = String(category || '').trim().toLowerCase();
  const typeLower = String(type || '').trim().toLowerCase();
  const extraLower = String(extraType || '').trim().toLowerCase();
  const typeHay = `${catLower} ${typeLower} ${extraLower}`.trim();
  const hay = `${typeHay} ${String(label || '').toLowerCase()}`;
  if (
    /\b(streetint|intersection|junction|crossing)\b/.test(typeHay) ||
    (!OSM_NON_INTERSECTION_CATEGORIES.has(catLower) &&
      !NON_INTERSECTION_VENUE_RE.test(label) &&
      looksLikeIntersection(label))
  ) {
    return 'intersection';
  }
  if (
    /^(country|countryname)$/.test(typeLower) ||
    /^(country|countryname)$/.test(extraLower) ||
    catLower === 'countryname' ||
    (catLower === 'boundary' && typeLower === 'country')
  ) {
    return 'country';
  }
  if (
    /^(state|province|region|territory|admin|state_district)$/.test(typeLower) ||
    /^(state|province|region|territory|admin)$/.test(extraLower) ||
    catLower === 'region' ||
    (catLower === 'subaddress' ? false : catLower === 'admin')
  ) {
    return 'state';
  }
  if (
    /^(county|subregion|subadmin|parish|borough|district_county)$/.test(typeLower) ||
    /^(county|subregion|subadmin|parish)$/.test(extraLower) ||
    catLower === 'subregion' ||
    catLower === 'subadmin' ||
    /\b(county|subregion|subadmin)\b/.test(typeHay)
  ) {
    return 'county';
  }
  if (
    /^(postal|postalcode|postcode|postalext|postal_code|zip)$/.test(catLower) ||
    /^(postal|postalcode|postcode|zip|zone improvement plan)$/.test(typeLower) ||
    /^(postcode|postal_code)$/.test(extraLower)
  ) {
    return 'postal';
  }
  if (
    /^(neighborhood|neighbourhood|suburb|quarter|sublocality|district|block)$/.test(typeLower) ||
    /^(neighborhood|neighbourhood|suburb|quarter|sublocality)$/.test(extraLower) ||
    catLower === 'neighborhood'
  ) {
    return 'neighborhood';
  }
  if (
    /^(town|village|hamlet|unincorporated|cdp|isolated_dwelling)$/.test(typeLower) ||
    /^(town|village|hamlet)$/.test(extraLower)
  ) {
    return 'town';
  }
  if (
    /^(city|locality|municipality|populated place|populatedplace|urban|metropolis|metro)$/.test(typeLower) ||
    /^(city|locality|municipality)$/.test(extraLower) ||
    catLower === 'locality' ||
    catLower === 'popplace' ||
    (catLower === 'place' && !/house|building|plot|island|farm/.test(typeLower))
  ) {
    return 'city';
  }
  if (catLower === 'boundary' && typeLower === 'administrative') {
    if (/\b(county|parish)\b/i.test(String(label || ''))) return 'county';
    return 'region';
  }
  if (/tourism|historic|park|plaza|square|monument|tower|stadium|landmark|bridge|attraction|museum|gallery/.test(hay)) {
    return 'landmark';
  }
  if (
    /poi|amenity|shop|restaurant|cafe|coffee|bar|bank|hotel|mall|office|store|company|cinema|theatre|studio|pharmacy|supermarket|food|retail/.test(
      hay
    )
  ) {
    return 'business';
  }
  return 'address';
}

function classifyGooglePlaceTypes(types = [], primaryType = '', label = '') {
  const arr = Array.isArray(types) ? types.map((t) => String(t || '').toLowerCase()) : [];
  const primary = String(primaryType || '').toLowerCase();
  const hay = `${primary} ${arr.join(' ')} ${String(label || '').toLowerCase()}`;

  if (
    arr.includes('intersection') ||
    primary === 'intersection' ||
    (!arr.includes('establishment') &&
      !arr.includes('point_of_interest') &&
      !arr.includes('museum') &&
      !arr.includes('tourist_attraction') &&
      !NON_INTERSECTION_VENUE_RE.test(label) &&
      looksLikeIntersection(label))
  ) {
    return 'intersection';
  }
  if (primary === 'country' || (arr.includes('country') && !arr.includes('locality') && !arr.includes('administrative_area_level_1') && !arr.includes('administrative_area_level_2'))) {
    return 'country';
  }
  if (primary === 'administrative_area_level_1' || (arr.includes('administrative_area_level_1') && !arr.includes('locality') && !arr.includes('administrative_area_level_2'))) {
    return 'state';
  }
  if (primary === 'administrative_area_level_2' || (arr.includes('administrative_area_level_2') && !arr.includes('locality'))) {
    return 'county';
  }
  if (
    primary === 'locality' ||
    primary === 'postal_town' ||
    primary === 'administrative_area_level_3' ||
    arr.includes('locality') ||
    arr.includes('postal_town') ||
    arr.includes('administrative_area_level_3')
  ) {
    return 'city';
  }
  if (primary === 'postal_code' || arr.includes('postal_code')) {
    return 'postal';
  }
  if (
    arr.includes('neighborhood') ||
    arr.includes('sublocality') ||
    arr.includes('sublocality_level_1')
  ) {
    return 'neighborhood';
  }
  if (
    /park|plaza|square|monument|landmark|tourist_attraction|museum|stadium|bridge|historical_landmark|performing_arts_theater|art_gallery|cultural_landmark/.test(
      hay
    )
  ) {
    return 'landmark';
  }
  if (
    arr.includes('street_address') ||
    arr.includes('premise') ||
    arr.includes('subpremise') ||
    arr.includes('route')
  ) {
    return 'address';
  }
  if (
    /restaurant|cafe|coffee|bar|store|shop|mall|hotel|lodging|bakery|brewery|pharmacy|bank|gym|studio|food|market|establishment|point_of_interest/.test(
      hay
    )
  ) {
    return 'business';
  }
  return 'address';
}

function normalizeGoogleViewport(vp) {
  if (!vp || typeof vp !== 'object') return null;
  // Places API (New): { low: { latitude, longitude }, high: { latitude, longitude } }
  // Geocoding API:    { southwest: { lat, lng }, northeast: { lat, lng } }
  const swLat = Number(vp?.low?.latitude ?? vp?.southwest?.lat);
  const swLng = Number(vp?.low?.longitude ?? vp?.southwest?.lng);
  const neLat = Number(vp?.high?.latitude ?? vp?.northeast?.lat);
  const neLng = Number(vp?.high?.longitude ?? vp?.northeast?.lng);
  if (
    !Number.isFinite(swLat) ||
    !Number.isFinite(swLng) ||
    !Number.isFinite(neLat) ||
    !Number.isFinite(neLng)
  ) {
    return null;
  }
  return {
    swLat: Number(swLat.toFixed(6)),
    swLng: Number(swLng.toFixed(6)),
    neLat: Number(neLat.toFixed(6)),
    neLng: Number(neLng.toFixed(6))
  };
}

/**
 * @param {string} url
 * @param {Record<string, any>} [optionsOrHeaders]
 * @param {number} [timeoutMs]
 * @param {typeof fetch} [fetchImpl]
 */
async function safeFetchJson(url, optionsOrHeaders = {}, timeoutMs = 4200, fetchImpl = fetch) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  const isInitObj =
    optionsOrHeaders &&
    typeof optionsOrHeaders === 'object' &&
    ('method' in optionsOrHeaders || 'body' in optionsOrHeaders || 'headers' in optionsOrHeaders);
  /** @type {RequestInit} */
  const init = isInitObj
    ? {
        method: optionsOrHeaders.method,
        headers: optionsOrHeaders.headers,
        body: optionsOrHeaders.body,
        signal: controller.signal
      }
    : { headers: optionsOrHeaders, signal: controller.signal };
  try {
    const res = await fetchImpl(url, init);
    if (!res.ok) return null;
    return await res.json();
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function createGeocodeError(message, statusCode = 400) {
  return Object.assign(new Error(message), { statusCode });
}

function cleanOwnerHandle(raw = '') {
  const cleaned = String(raw || '')
    .trim()
    .replace(/^@+/, '');
  if (!cleaned || cleaned.includes('@')) return '';
  return `@${cleaned}`;
}

function extractLandSearchCoords(land) {
  const lat = Number(
    land?.volume?.centerLat ??
      land?.centerLat ??
      land?.center_lat ??
      land?.bounds?.center?.[0] ??
      land?.lat
  );
  const lng = Number(
    land?.volume?.centerLng ??
      land?.centerLng ??
      land?.center_lng ??
      land?.bounds?.center?.[1] ??
      land?.lng
  );
  if (Number.isFinite(lat) && Number.isFinite(lng) && lat >= -85 && lat <= 85 && lng >= -180 && lng <= 180) {
    return { lat, lng };
  }
  const gh = String(land?.geohash || '').trim().toLowerCase() ||
    String(land?.parcelId || land?.parcel_id || '')
      .replace(/^GLAND-/i, '')
      .trim()
      .toLowerCase();
  if (gh.length >= 6) {
    try {
      const b = decodeGeohashBounds(gh);
      if (Array.isArray(b?.center) && Number.isFinite(b.center[0]) && Number.isFinite(b.center[1])) {
        return { lat: Number(b.center[0]), lng: Number(b.center[1]) };
      }
    } catch {
      // ignore invalid geohash
    }
  }
  return null;
}

function parseOptionalBiasCoords(lat, lng) {
  if (lat === null || lat === undefined || lat === '' || lng === null || lng === undefined || lng === '') {
    return { bLat: NaN, bLng: NaN, hasBias: false };
  }
  const bLat = Number(lat);
  const bLng = Number(lng);
  const hasBias = Number.isFinite(bLat) && Number.isFinite(bLng) && bLat >= -85 && bLat <= 85 && bLng >= -180 && bLng <= 180;
  return { bLat, bLng, hasBias };
}

/**
 * Pure, privacy-safe Virtual Land matcher shared by backend DB search and instant client filtering.
 * Matches custom land name, display name, parcel ID (`GLAND-...`), description/curation note,
 * public `@username`, and visible sculpture titles on that land. Never reads or leaks emails/subs.
 */
export function searchVirtualLandsList(lands = [], { query = '', lat = null, lng = null, limit = 6 } = {}) {
  const q = String(query || '').trim();
  const qLower = q.toLowerCase();
  const qNoAt = qLower.replace(/^@+/, '');
  const maxResults = Math.max(1, Math.min(20, Number(limit) || 6));
  if (qLower.length < 2 || !Array.isArray(lands) || lands.length === 0) return [];

  const { bLat, bLng, hasBias } = parseOptionalBiasCoords(lat, lng);

  const tokens = qLower
    .split(/[^a-z0-9@_-]+/)
    .map((t) => t.replace(/^@+/, ''))
    .filter((t) => t.length >= 2 && !['land', 'the', 'and', 'near'].includes(t));

  const scored = [];
  for (const land of lands) {
    if (!land || typeof land !== 'object') continue;
    const parcelId = String(land.parcelId || land.parcel_id || '').trim().toUpperCase();
    if (!parcelId) continue;
    const coords = extractLandSearchCoords(land);
    if (!coords) continue;

    const customName = String(land.customName || land.custom_name || '').trim();
    const displayName = String(
      customName || land.displayName || land.display_name || land.placeName || land.place_name || parcelId
    ).trim();
    const description = String(
      land.description || land.curationNote || land.curation_note || ''
    ).trim();
    const ownerHandle = cleanOwnerHandle(
      land.ownerUsername ||
        land.owner_username ||
        land.stewardUsername ||
        land.steward_username ||
        land.collaboratorUsername ||
        land.collaborator_username ||
        land.firstClaimantUsername ||
        land.first_claimant_username ||
        (String(land.stewardName || '').trim().startsWith('@') ? land.stewardName : '') ||
        (String(land.firstClaimantName || '').trim().startsWith('@') ? land.firstClaimantName : '') ||
        ''
    );
    const sculptureTitles = Array.isArray(land.sculptureTitles)
      ? land.sculptureTitles
      : Array.isArray(land.sculptures)
      ? land.sculptures.map((s) => String(s?.title || '').trim()).filter(Boolean)
      : String(land.sculpture_titles || '')
          .split('||')
          .map((s) => s.trim())
          .filter(Boolean);
    const sculptureCount = Number.isFinite(Number(land.sculptureCount ?? land.sculpture_count))
      ? Number(land.sculptureCount ?? land.sculpture_count)
      : Array.isArray(land.sculptures)
      ? land.sculptures.length
      : sculptureTitles.length;

    const nameLower = displayName.toLowerCase();
    const pidLower = parcelId.toLowerCase();
    const descLower = description.toLowerCase();
    const placeLower = String(land.placeName || land.place_name || '').trim().toLowerCase();
    const ownerLower = ownerHandle.toLowerCase();
    const ownerBare = ownerLower.replace(/^@+/, '');
    const scTitlesLower = sculptureTitles.join(' · ').toLowerCase();

    let matchScore = 0;
    if (pidLower === qLower) matchScore = 175;
    else if (nameLower === qLower) matchScore = 170;
    else if (nameLower.startsWith(qLower)) matchScore = 148;
    else if (pidLower.startsWith(qLower)) matchScore = 140;
    else if (qNoAt.length >= 2 && ownerBare && ownerBare === qNoAt) matchScore = 138;
    else if (qNoAt.length >= 2 && ownerBare && ownerBare.startsWith(qNoAt)) matchScore = 122;
    else if (nameLower.includes(qLower)) matchScore = 132;
    else if (scTitlesLower && scTitlesLower.includes(qLower)) matchScore = 116;
    else if (descLower && descLower.includes(qLower)) matchScore = 104;
    else if (pidLower.includes(qLower)) matchScore = 112;
    else if (tokens.length > 0) {
      const hay = `${nameLower} ${pidLower} ${ownerBare} ${placeLower} ${descLower} ${scTitlesLower}`;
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
      if (hits === tokens.length) {
        matchScore = 108 + Math.min(18, hits * 4);
      } else if (hits > 0 && tokens.length >= 3 && hits / tokens.length >= 0.6) {
        matchScore = 88 + (hits / tokens.length) * 16;
      } else if (hits > 0 && tokens.length === 2 && matchesSearchToken(nameLower, tokens[0]) && isAreaLikeSearchQuery(q)) {
        // Still allow a land whose own title directly names the searched town (e.g. "OH DEER, MINERAL" for "mineral,ca")
        matchScore = 94;
      }
    }

    if (matchScore <= 0) continue;

    const distanceMeters = hasBias
      ? Math.round(haversineMeters(bLat, bLng, coords.lat, coords.lng))
      : null;

    let proximityBoost = 0;
    if (hasBias && Number.isFinite(distanceMeters)) {
      if (distanceMeters <= 1500) proximityBoost = 16;
      else if (distanceMeters <= 10000) proximityBoost = 10;
      else if (distanceMeters <= 50000) proximityBoost = 5;
    }

    const matchedArtTitle =
      !nameLower.includes(qLower) && scTitlesLower.includes(qLower)
        ? sculptureTitles.find((t) => t.toLowerCase().includes(qLower)) || ''
        : '';
    const subParts = [
      ownerHandle,
      sculptureCount > 0 ? `${sculptureCount} ${sculptureCount === 1 ? 'art' : 'arts'}` : 'Virtual Land',
      matchedArtTitle
        ? `Has "${matchedArtTitle.slice(0, 32)}"`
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
      geohash: String(land.geohash || parcelId.replace(/^GLAND-/i, '').toLowerCase()),
      lat: Number(coords.lat.toFixed(6)),
      lng: Number(coords.lng.toFixed(6)),
      sculptureCount,
      ownerUsername: ownerHandle ? ownerHandle.slice(1) : '',
      distanceMeters,
      _providerScore: matchScore + proximityBoost,
      _rank: matchScore + proximityBoost
    });
  }

  scored.sort((a, b) => b._rank - a._rank);
  return scored.slice(0, maxResults);
}

async function fetchVirtualLandSearchRows(db) {
  if (!db || typeof db.all !== 'function') return [];
  try {
    const rows = await db.all(
      `SELECT
        lp.parcel_id,
        lp.geohash,
        COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
        COALESCE(lv.center_lng, lp.center_lng) AS center_lng,
        COALESCE(pc.custom_name, '') AS custom_name,
        COALESCE(pc.curation_note, '') AS curation_note,
        COALESCE(u.username, '') AS owner_username,
        COALESCE(
          (SELECT COUNT(*) FROM sculptures s WHERE s.parcel_id = lp.parcel_id AND s.hidden = 0),
          lp.sculpture_count,
          0
        ) AS sculpture_count,
        COALESCE(
          (SELECT GROUP_CONCAT(s.title, '||') FROM sculptures s WHERE s.parcel_id = lp.parcel_id AND s.hidden = 0),
          ''
        ) AS sculpture_titles,
        COALESCE(
          (SELECT s.place_name FROM sculptures s WHERE s.parcel_id = lp.parcel_id AND s.hidden = 0 AND s.place_name != '' ORDER BY s.created_at DESC LIMIT 1),
          ''
        ) AS place_name
       FROM land_parcels lp
       LEFT JOIN land_volumes lv ON lv.parcel_id = lp.parcel_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       LEFT JOIN users u ON u.id = COALESCE(NULLIF(pc.owner_sub, ''), lp.first_claimant_sub)
       ORDER BY lp.updated_at DESC
       LIMIT 400`
    );
    return Array.isArray(rows) ? rows : [];
  } catch {
    return [];
  }
}

/**
 * Fast, privacy-safe single-pass Virtual Land search across D1 / SQLite (`land_parcels`,
 * `parcel_curations`, `land_volumes`, public `users.username`, and visible `sculptures`).
 */
export async function searchVirtualLandsInDb(db, { query = '', lat = null, lng = null, limit = 6 } = {}) {
  const q = String(query || '').trim();
  if (!db || typeof db.all !== 'function' || q.length < 2) return [];
  const rows = await fetchVirtualLandSearchRows(db);
  return searchVirtualLandsList(rows, { query: q, lat, lng, limit });
}

function scoreCandidate(cand, query, biasLat, biasLng, hasBias) {
  let score = Number(cand._providerScore || 50);
  const qLower = String(query || '').trim().toLowerCase();
  const labelLower = String(cand.label || '').toLowerCase();
  const fullLower = `${labelLower} ${String(cand.subtitle || '').toLowerCase()}`;

  // Exact or prefix match boost
  const expanded = expandAreaSearchQuery(qLower);
  const placePartLower = expanded.placePart.toLowerCase();
  if (labelLower === qLower) score += 40;
  else if (expanded.hasCommaState && labelLower === placePartLower) score += 44;
  else if (labelLower.startsWith(qLower)) score += 22;
  else if (expanded.hasCommaState && placePartLower.length >= 2 && labelLower.startsWith(placePartLower)) score += 24;
  else if (fullLower.includes(qLower)) score += 12;

  // Area queries strongly boost city / town / county / state / region results over street addresses
  if (isAreaLikeSearchQuery(qLower)) {
    if (expanded.isCountyQuery && cand.category === 'county') score += 52;
    else if (expanded.isExactState && cand.category === 'state') score += 58;
    else if (expanded.isPostalQuery && cand.category === 'postal') score += 52;
    else if (isAreaSearchCategory(cand.category)) score += 38;
    else score -= 12;

    if (expanded.stateAbbr) {
      const candStateCode = String(cand.stateCode || resolveUsStateInfo(cand.state || '')?.abbr || '').toUpperCase();
      if (candStateCode === expanded.stateAbbr) score += 28;
      else if (candStateCode && candStateCode !== expanded.stateAbbr) score -= 24;
    }
    if (cand.county) score += 4;
  }

  // Intersection query strongly prefers actual street intersections over businesses containing "&"
  if (looksLikeIntersection(qLower)) {
    if (cand.category === 'intersection') score += 55;
    else if (cand.category === 'business') score -= 18;
  }

  // Token overlap bonus (handles explicit city/neighborhood names like "Times Square" or "San Francisco")
  const tokens = qLower
    .split(/[^a-z0-9]+/)
    .filter((t) => t.length >= 3 && !['and', 'the', 'ave', 'street', 'road', 'blvd'].includes(t));
  let matchedTokens = 0;
  for (const tok of tokens) {
    if (fullLower.includes(tok)) matchedTokens += 1;
  }
  if (tokens.length > 0) {
    score += (matchedTokens / tokens.length) * 28;
  }

  // Proximity boost around current map center when available
  if (hasBias && Number.isFinite(cand.distanceMeters)) {
    if (cand.distanceMeters <= 1500) score += 42;
    else if (cand.distanceMeters <= 8000) score += 32;
    else if (cand.distanceMeters <= 35000) score += 20;
    else if (cand.distanceMeters <= 150000) score += 8;
  }

  return score;
}

async function searchGooglePlacesAndGeocode({
  query,
  biasLat,
  biasLng,
  hasBias,
  maxResults,
  googleMapsApiKey,
  fetchImpl = fetch
}) {
  const apiKey = String(googleMapsApiKey || '').trim();
  if (!apiKey) return { candidates: [], usedGoogle: false };

  const textBody = {
    textQuery: query,
    pageSize: Math.min(10, maxResults + 2)
  };
  if (hasBias) {
    textBody.locationBias = {
      circle: {
        center: { latitude: biasLat, longitude: biasLng },
        radius: 25000.0
      }
    };
  }

  const shouldAlsoGeocode =
    looksLikeIntersection(query) ||
    isAreaLikeSearchQuery(query) ||
    /\d/.test(query) ||
    query.includes(',');

  const boundsParam = hasBias
    ? `&bounds=${encodeURIComponent(
        `${(biasLat - 0.25).toFixed(4)},${(biasLng - 0.25).toFixed(4)}|${(biasLat + 0.25).toFixed(4)},${(biasLng + 0.25).toFixed(4)}`
      )}`
    : '';
  const geocodeUrl = `${GOOGLE_GEOCODE_URL}?address=${encodeURIComponent(query)}${boundsParam}&key=${encodeURIComponent(apiKey)}`;

  const [placesData, geocodeData] = await Promise.all([
    safeFetchJson(
      GOOGLE_PLACES_TEXT_SEARCH_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey,
          'X-Goog-FieldMask': GOOGLE_PLACES_FIELD_MASK
        },
        body: JSON.stringify(textBody)
      },
      4000,
      fetchImpl
    ),
    shouldAlsoGeocode
      ? safeFetchJson(geocodeUrl, { Accept: 'application/json' }, 3600, fetchImpl)
      : Promise.resolve(null)
  ]);

  const candidates = [];
  let usedGoogle = false;

  if (Array.isArray(placesData?.places)) {
    usedGoogle = true;
    for (let idx = 0; idx < placesData.places.length; idx += 1) {
      const place = placesData.places[idx];
      const rLat = Number(place?.location?.latitude);
      const rLng = Number(place?.location?.longitude);
      if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
      const gh = encodeGeohash(rLat, rLng, 8);
      const label = String(
        place?.displayName?.text || place?.shortFormattedAddress || place?.formattedAddress || query
      ).trim();
      const addrParts = extractGoogleAddressParts(place.addressComponents);
      const category = classifyGooglePlaceTypes(place.types, place.primaryType, label);
      const isArea = isAreaSearchCategory(category);
      const rawSub = String(
        place?.shortFormattedAddress || place?.formattedAddress || `GLAND-${gh.toUpperCase()}`
      ).trim();
      const hasStructuredArea = Boolean(
        (category !== 'county' && category !== 'state' && addrParts.county) ||
        (category !== 'state' && addrParts.state) ||
        (category === 'state' && addrParts.country)
      );
      const subtitle = isArea
        ? dedupeLocationSubtitle(
            [
              category !== 'county' && category !== 'state' ? addrParts.county : '',
              category !== 'state' ? addrParts.state : '',
              category === 'state' || !hasStructuredArea ? addrParts.country : '',
              !hasStructuredArea ? place?.formattedAddress : ''
            ],
            { label, fallback: rawSub, maxParts: 3 }
          )
        : rawSub === label
        ? dedupeLocationSubtitle([place?.formattedAddress], { label, fallback: `GLAND-${gh.toUpperCase()}`, maxParts: 3 })
        : rawSub;
      const viewport =
        normalizeGoogleViewport(place.viewport) ||
        (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null);
      candidates.push({
        id: `gplace-${place.id || `${rLat.toFixed(5)},${rLng.toFixed(5)}`}`,
        placeId: place.id || '',
        label,
        subtitle,
        category,
        areaLabel: formatLocationCategoryBadge(category),
        isRegion: isArea || undefined,
        city: addrParts.city || undefined,
        county: addrParts.county || undefined,
        state: addrParts.state || undefined,
        stateCode: addrParts.stateCode || undefined,
        country: addrParts.country || undefined,
        lat: Number(rLat.toFixed(6)),
        lng: Number(rLng.toFixed(6)),
        parcelId: `GLAND-${gh.toUpperCase()}`,
        viewport,
        distanceMeters: hasBias ? Math.round(haversineMeters(biasLat, biasLng, rLat, rLng)) : null,
        source: 'google-places',
        _providerScore: Math.max(82, 108 - idx * 3)
      });
    }
  }

  if (geocodeData?.status === 'OK' && Array.isArray(geocodeData.results)) {
    usedGoogle = true;
    for (let idx = 0; idx < Math.min(maxResults, geocodeData.results.length); idx += 1) {
      const item = geocodeData.results[idx];
      const rLat = Number(item?.geometry?.location?.lat);
      const rLng = Number(item?.geometry?.location?.lng);
      if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
      const gh = encodeGeohash(rLat, rLng, 8);
      const formatted = String(item.formatted_address || query).trim();
      const parts = formatted.split(',').map((s) => s.trim()).filter(Boolean);
      const label = parts[0] || formatted;
      const addrParts = extractGoogleAddressParts(item.address_components);
      const category = classifyGooglePlaceTypes(item.types, '', label);
      const isArea = isAreaSearchCategory(category);
      const subtitle = dedupeLocationSubtitle(
        isArea ? [addrParts.county, addrParts.state, parts.slice(1).join(', ')] : [parts.slice(1).join(', ')],
        { label, fallback: `GLAND-${gh.toUpperCase()}`, maxParts: 3 }
      );
      const viewport =
        normalizeGoogleViewport(item?.geometry?.bounds || item?.geometry?.viewport) ||
        (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null);
      candidates.push({
        id: `ggeo-${item.place_id || `${rLat.toFixed(5)},${rLng.toFixed(5)}`}`,
        placeId: item.place_id || '',
        label,
        subtitle,
        category,
        areaLabel: formatLocationCategoryBadge(category),
        isRegion: isArea || undefined,
        city: addrParts.city || undefined,
        county: addrParts.county || undefined,
        state: addrParts.state || undefined,
        stateCode: addrParts.stateCode || undefined,
        country: addrParts.country || undefined,
        lat: Number(rLat.toFixed(6)),
        lng: Number(rLng.toFixed(6)),
        parcelId: `GLAND-${gh.toUpperCase()}`,
        viewport,
        distanceMeters: hasBias ? Math.round(haversineMeters(biasLat, biasLng, rLat, rLng)) : null,
        source: 'google-geocode',
        _providerScore: Math.max(78, 100 - idx * 3)
      });
    }
  }

  // If Text Search didn't run or returned very few matches (e.g. partial prefix typing), supplement with Google Places Autocomplete
  if (candidates.length < 3) {
    const autoBody = { input: query };
    if (hasBias) {
      autoBody.locationBias = {
        circle: {
          center: { latitude: biasLat, longitude: biasLng },
          radius: 25000.0
        }
      };
    }
    const autoData = await safeFetchJson(
      GOOGLE_PLACES_AUTOCOMPLETE_URL,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Goog-Api-Key': apiKey
        },
        body: JSON.stringify(autoBody)
      },
      3200,
      fetchImpl
    );
    if (Array.isArray(autoData?.suggestions) && autoData.suggestions.length > 0) {
      usedGoogle = true;
      for (let idx = 0; idx < Math.min(maxResults, autoData.suggestions.length); idx += 1) {
        const pred = autoData.suggestions[idx]?.placePrediction;
        if (!pred?.placeId) continue;
        const alreadyHas = candidates.some((c) => c.placeId && c.placeId === pred.placeId);
        if (alreadyHas) continue;
        const mainText = String(
          pred?.structuredFormat?.mainText?.text || pred?.text?.text || query
        ).trim();
        const secondaryText = String(
          pred?.structuredFormat?.secondaryText?.text || ''
        ).trim();
        candidates.push({
          id: `gauto-${pred.placeId}`,
          placeId: pred.placeId,
          label: mainText,
          subtitle: secondaryText || 'Google Maps place',
          category: classifyGooglePlaceTypes(pred.types, '', mainText),
          lat: null,
          lng: null,
          parcelId: '',
          requiresResolve: true,
          distanceMeters: Number.isFinite(Number(pred.distanceMeters))
            ? Math.round(Number(pred.distanceMeters))
            : null,
          source: 'google-autocomplete',
          _providerScore: Math.max(74, 92 - idx * 3)
        });
      }
    }
  }

  // Final Google Geocoding fallback when Places API (New) isn't enabled on the key yet
  if (candidates.length === 0 && !shouldAlsoGeocode) {
    const fallbackGeo = await safeFetchJson(geocodeUrl, { Accept: 'application/json' }, 3600, fetchImpl);
    if (fallbackGeo?.status === 'OK' && Array.isArray(fallbackGeo.results)) {
      usedGoogle = true;
      for (let idx = 0; idx < Math.min(maxResults, fallbackGeo.results.length); idx += 1) {
        const item = fallbackGeo.results[idx];
        const rLat = Number(item?.geometry?.location?.lat);
        const rLng = Number(item?.geometry?.location?.lng);
        if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
        const gh = encodeGeohash(rLat, rLng, 8);
        const formatted = String(item.formatted_address || query).trim();
        const parts = formatted.split(',').map((s) => s.trim()).filter(Boolean);
        const label = parts[0] || formatted;
        const subtitle = parts.slice(1).join(', ') || `GLAND-${gh.toUpperCase()}`;
        candidates.push({
          id: `ggeo-${item.place_id || `${rLat.toFixed(5)},${rLng.toFixed(5)}`}`,
          placeId: item.place_id || '',
          label,
          subtitle,
          category: classifyGooglePlaceTypes(item.types, '', label),
          lat: Number(rLat.toFixed(6)),
          lng: Number(rLng.toFixed(6)),
          parcelId: `GLAND-${gh.toUpperCase()}`,
          viewport: normalizeGoogleViewport(item?.geometry?.viewport),
          distanceMeters: hasBias ? Math.round(haversineMeters(biasLat, biasLng, rLat, rLng)) : null,
          source: 'google-geocode',
          _providerScore: Math.max(76, 98 - idx * 3)
        });
      }
    }
  }

  return { candidates, usedGoogle };
}

/**
 * Resolves a Google Place ID (e.g. from Google Places Autocomplete) into exact coordinates,
 * address metadata, and viewport bounds using Google Places API (New) with Geocoding fallback.
 */
export async function resolveGooglePlaceDetails({
  placeId = '',
  googleMapsApiKey = '',
  lat = null,
  lng = null,
  fetchImpl = fetch
} = {}) {
  const cleanId = String(placeId || '').trim();
  const apiKey = String(googleMapsApiKey || '').trim();
  if (!/^[A-Za-z0-9_-]{6,220}$/.test(cleanId)) {
    throw createGeocodeError('Invalid Google placeId', 400);
  }
  if (!apiKey) {
    throw createGeocodeError('Google Maps API key is not configured', 503);
  }

  const { bLat, bLng, hasBias } = parseOptionalBiasCoords(lat, lng);

  const detailUrl = `${GOOGLE_PLACES_DETAILS_BASE_URL}${encodeURIComponent(cleanId)}`;
  const place = await safeFetchJson(
    detailUrl,
    {
      method: 'GET',
      headers: {
        'X-Goog-Api-Key': apiKey,
        'X-Goog-FieldMask': GOOGLE_PLACE_DETAIL_FIELD_MASK
      }
    },
    4000,
    fetchImpl
  );

  if (place && Number.isFinite(Number(place?.location?.latitude)) && Number.isFinite(Number(place?.location?.longitude))) {
    const rLat = Number(place.location.latitude);
    const rLng = Number(place.location.longitude);
    const gh = encodeGeohash(rLat, rLng, 8);
    const label = String(
      place?.displayName?.text || place?.shortFormattedAddress || place?.formattedAddress || 'Selected Place'
    ).trim();
    const addrParts = extractGoogleAddressParts(place.addressComponents);
    const category = classifyGooglePlaceTypes(place.types, place.primaryType, label);
    const isArea = isAreaSearchCategory(category);
    const rawSub = String(
      place?.shortFormattedAddress || place?.formattedAddress || `GLAND-${gh.toUpperCase()}`
    ).trim();
    const subtitle = isArea
      ? dedupeLocationSubtitle(
          [addrParts.county, addrParts.state, place?.formattedAddress],
          { label, fallback: rawSub, maxParts: 3 }
        )
      : rawSub === label
      ? dedupeLocationSubtitle([place?.formattedAddress], { label, fallback: `GLAND-${gh.toUpperCase()}`, maxParts: 3 })
      : rawSub;
    return {
      result: {
        id: `gplace-${place.id || cleanId}`,
        placeId: place.id || cleanId,
        label,
        subtitle,
        category,
        areaLabel: formatLocationCategoryBadge(category),
        isRegion: isArea || undefined,
        city: addrParts.city || undefined,
        county: addrParts.county || undefined,
        state: addrParts.state || undefined,
        stateCode: addrParts.stateCode || undefined,
        country: addrParts.country || undefined,
        lat: Number(rLat.toFixed(6)),
        lng: Number(rLng.toFixed(6)),
        parcelId: `GLAND-${gh.toUpperCase()}`,
        viewport:
          normalizeGoogleViewport(place.viewport) ||
          (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null),
        distanceMeters: hasBias ? Math.round(haversineMeters(bLat, bLng, rLat, rLng)) : null,
        source: 'google-places'
      }
    };
  }

  // Fallback to Google Geocoding API by place_id
  const geoUrl = `${GOOGLE_GEOCODE_URL}?place_id=${encodeURIComponent(cleanId)}&key=${encodeURIComponent(apiKey)}`;
  const geoData = await safeFetchJson(geoUrl, { Accept: 'application/json' }, 3600, fetchImpl);
  const first = geoData?.status === 'OK' ? geoData?.results?.[0] : null;
  if (first && Number.isFinite(Number(first?.geometry?.location?.lat)) && Number.isFinite(Number(first?.geometry?.location?.lng))) {
    const rLat = Number(first.geometry.location.lat);
    const rLng = Number(first.geometry.location.lng);
    const gh = encodeGeohash(rLat, rLng, 8);
    const formatted = String(first.formatted_address || 'Selected Place').trim();
    const parts = formatted.split(',').map((s) => s.trim()).filter(Boolean);
    const label = parts[0] || formatted;
    const subtitle = parts.slice(1).join(', ') || `GLAND-${gh.toUpperCase()}`;
    return {
      result: {
        id: `ggeo-${first.place_id || cleanId}`,
        placeId: first.place_id || cleanId,
        label,
        subtitle,
        category: classifyGooglePlaceTypes(first.types, '', label),
        lat: Number(rLat.toFixed(6)),
        lng: Number(rLng.toFixed(6)),
        parcelId: `GLAND-${gh.toUpperCase()}`,
        viewport: normalizeGoogleViewport(first?.geometry?.viewport),
        distanceMeters: hasBias ? Math.round(haversineMeters(bLat, bLng, rLat, rLng)) : null,
        source: 'google-geocode'
      }
    };
  }

  throw createGeocodeError('Place details not found', 404);
}

/**
 * Searches Virtual Lands (by name, description, @owner, artwork title, or GLAND ID) AND
 * real-world places/intersections/businesses/addresses using Google Places API (New) +
 * Google Geocoding API when `googleMapsApiKey` is configured, with automatic fallback to
 * ArcGIS World Geocoder + Photon + Nominatim so search never breaks.
 */
export async function searchLocations({
  query = '',
  lat = null,
  lng = null,
  limit = 8,
  googleMapsApiKey = '',
  db = null,
  lands = null,
  fetchImpl = fetch
} = {}) {
  const q = String(query || '').trim().slice(0, 140);
  const maxResults = Math.max(1, Math.min(12, Number(limit) || 8));
  if (q.length < 2) {
    return { query: q, results: [], provider: 'none' };
  }

  const { bLat, bLng, hasBias } = parseOptionalBiasCoords(lat, lng);

  // 1. Direct parcel ID shortcut (GLAND-...) — enrich with claimed land name/owner if present in DB/list
  if (/^GLAND-[0-9A-Z]{6,10}$/i.test(q)) {
    const cleanId = q.toUpperCase();
    const gh = cleanId.slice(6).toLowerCase();
    const matchedLands = Array.isArray(lands)
      ? searchVirtualLandsList(lands, { query: cleanId, lat, lng, limit: 2 })
      : db
      ? await searchVirtualLandsInDb(db, { query: cleanId, lat, lng, limit: 2 })
      : [];
    const exactLand = matchedLands.find((l) => l.parcelId === cleanId);
    if (exactLand) {
      return {
        query: q,
        provider: 'lands',
        results: [
          {
            id: exactLand.id,
            label: exactLand.label,
            subtitle: exactLand.subtitle,
            category: 'land',
            isVirtualLand: true,
            lat: exactLand.lat,
            lng: exactLand.lng,
            parcelId: exactLand.parcelId,
            geohash: exactLand.geohash,
            sculptureCount: exactLand.sculptureCount,
            ownerUsername: exactLand.ownerUsername,
            distanceMeters: exactLand.distanceMeters
          }
        ]
      };
    }
    const bounds = decodeGeohashBounds(gh);
    return {
      query: q,
      provider: 'parcel',
      results: [
        {
          id: cleanId,
          label: `${cleanId} (Virtual Land Parcel)`,
          subtitle: `${bounds.center[0]}, ${bounds.center[1]}`,
          category: 'parcel',
          lat: bounds.center[0],
          lng: bounds.center[1],
          parcelId: cleanId
        }
      ]
    };
  }

  // 2. Direct lat, lng coordinate shortcut
  const coord = normalizeCoordinateQuery(q);
  if (coord) {
    const gh = encodeGeohash(coord.lat, coord.lng, 8);
    const parcelId = `GLAND-${gh.toUpperCase()}`;
    return {
      query: q,
      provider: 'coordinates',
      results: [
        {
          id: `${coord.lat},${coord.lng}`,
          label: `${coord.lat.toFixed(5)}, ${coord.lng.toFixed(5)}`,
          subtitle: `Virtual Land ${parcelId}`,
          category: 'coordinates',
          lat: coord.lat,
          lng: coord.lng,
          parcelId
        }
      ]
    };
  }

  // 3. Search Virtual Lands & local region clusters in parallel with Google Maps APIs (or fallback geocoders)
  const expandedQuery = expandAreaSearchQuery(q);
  const remoteQuery = expandedQuery.normalizedQuery || q;
  const biasLatOrNull = hasBias ? bLat : null;
  const biasLngOrNull = hasBias ? bLng : null;
  const landRowsPromise = Array.isArray(lands)
    ? Promise.resolve(lands)
    : db
    ? fetchVirtualLandSearchRows(db)
    : Promise.resolve([]);

  const hasGoogleKey = Boolean(String(googleMapsApiKey || '').trim());
  const googlePromise = hasGoogleKey
    ? searchGooglePlacesAndGeocode({
        query: remoteQuery,
        biasLat: bLat,
        biasLng: bLng,
        hasBias,
        maxResults,
        googleMapsApiKey,
        fetchImpl
      })
    : Promise.resolve({ candidates: [], usedGoogle: false });

  const [landRows, googleOut] = await Promise.all([landRowsPromise, googlePromise]);
  const landMatches = searchVirtualLandsList(landRows, {
    query: q,
    lat: biasLatOrNull,
    lng: biasLngOrNull,
    limit: Math.min(5, maxResults)
  });
  const localRegionCandidates = buildLocalRegionSearchCandidates(landRows, [], {
    query: q,
    bias: hasBias ? { lat: bLat, lng: bLng } : null,
    limit: Math.min(4, maxResults)
  });

  let placeCandidates = [...googleOut.candidates];
  let usedGoogle = googleOut.usedGoogle && placeCandidates.length > 0;

  // 4. Automatic fallback to ArcGIS + Photon + Nominatim whenever Google Maps key is unset or yielded zero hits
  if (!usedGoogle) {
    const arcgisUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/findAddressCandidates?f=json&SingleLine=${encodeURIComponent(
      remoteQuery
    )}&outFields=Match_addr,Addr_type,Type,PlaceName,City,Subregion,Region,RegionAbbr,CntryName,Postal&maxLocations=${maxResults}${
      hasBias ? `&location=${encodeURIComponent(`${bLng},${bLat}`)}` : ''
    }`;

    const viewboxParam = hasBias
      ? `&viewbox=${encodeURIComponent(
          `${(bLng - 0.35).toFixed(4)},${(bLat + 0.35).toFixed(4)},${(bLng + 0.35).toFixed(4)},${(bLat - 0.35).toFixed(4)}`
        )}&bounded=0`
      : '';
    const nominatimUrl = `https://nominatim.openstreetmap.org/search?format=jsonv2&addressdetails=1&limit=${maxResults}&q=${encodeURIComponent(
      remoteQuery
    )}${viewboxParam}`;

    const photonUrl = `https://photon.komoot.io/api/?q=${encodeURIComponent(remoteQuery)}&limit=${maxResults}${
      hasBias ? `&lat=${encodeURIComponent(String(bLat))}&lon=${encodeURIComponent(String(bLng))}` : ''
    }`;

    const [arcgisData, photonData, nomData] = await Promise.all([
      safeFetchJson(arcgisUrl, { Accept: 'application/json' }, 4200, fetchImpl),
      safeFetchJson(photonUrl, { Accept: 'application/json' }, 4200, fetchImpl),
      safeFetchJson(
        nominatimUrl,
        {
          'User-Agent': 'SPRAY.LAND/1.0 (+https://spray.land)',
          Accept: 'application/json'
        },
        4200,
        fetchImpl
      )
    ]);

    const fallbackList = [];

    if (Array.isArray(arcgisData?.candidates)) {
      for (const c of arcgisData.candidates) {
        const rLat = Number(c?.location?.y);
        const rLng = Number(c?.location?.x);
        if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
        const attrs = c.attributes || {};
        const gh = encodeGeohash(rLat, rLng, 8);
        const addrType = String(attrs.Addr_type || '');
        const placeType = String(attrs.Type || '');
        const rawAddr = String(attrs.Match_addr || c.address || q);
        const label = String(attrs.PlaceName || rawAddr.split(',')[0] || q).trim();
        const category = classifyOsmType(addrType, placeType, `${label} ${addrType}`);
        const isArea = isAreaSearchCategory(category);
        const city = String(attrs.City || '').trim();
        const countyRaw = String(attrs.Subregion || '').trim();
        const county =
          countyRaw && !/\b(county|parish|borough)\b/i.test(countyRaw) && String(attrs.CntryName || '').toLowerCase().includes('united states')
            ? `${countyRaw} County`
            : countyRaw;
        const state = String(attrs.Region || '').trim();
        const stateCode = String(attrs.RegionAbbr || resolveUsStateInfo(state)?.abbr || '').trim();
        const country = String(attrs.CntryName || '').trim();
        const streetLead =
          !isArea && attrs.PlaceName && rawAddr !== attrs.PlaceName
            ? rawAddr.split(',').slice(0, 2).join(',').trim()
            : '';
        const subtitle = isArea
          ? dedupeLocationSubtitle(
              [
                category === 'neighborhood' || category === 'postal' ? city : '',
                category !== 'county' && category !== 'state' && category !== 'country' ? county : '',
                category !== 'state' && category !== 'country' ? state : '',
                category === 'state' || category === 'country' || !state ? country : '',
                rawAddr.split(',').slice(1).join(',')
              ],
              { label, fallback: country || `GLAND-${gh.toUpperCase()}`, maxParts: 3 }
            )
          : dedupeLocationSubtitle(
              [streetLead, city, county, stateCode || state, rawAddr.split(',').slice(1, 3).join(',')],
              { label, fallback: `GLAND-${gh.toUpperCase()}`, maxParts: 3 }
            );
        const viewport =
          normalizeRegionViewport(c.extent) ||
          (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null);

        fallbackList.push({
          id: `arc-${rLat.toFixed(5)},${rLng.toFixed(5)}-${label.slice(0, 16)}`,
          label,
          subtitle,
          category,
          areaLabel: formatLocationCategoryBadge(category),
          isRegion: isArea || undefined,
          city: city || undefined,
          county: county || undefined,
          state: state || undefined,
          stateCode: stateCode || undefined,
          country: country || undefined,
          lat: Number(rLat.toFixed(6)),
          lng: Number(rLng.toFixed(6)),
          parcelId: `GLAND-${gh.toUpperCase()}`,
          viewport,
          distanceMeters: hasBias ? Math.round(haversineMeters(bLat, bLng, rLat, rLng)) : null,
          source: 'arcgis',
          _providerScore: Math.min(95, Number(c.score || 75))
        });
      }
    }

    if (Array.isArray(photonData?.features)) {
      for (const feat of photonData.features) {
        const coords = feat?.geometry?.coordinates;
        const props = feat?.properties || {};
        if (!Array.isArray(coords) || coords.length < 2) continue;
        const rLng = Number(coords[0]);
        const rLat = Number(coords[1]);
        if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
        const gh = encodeGeohash(rLat, rLng, 8);
        const nameParts = [
          props.name,
          props.street && props.housenumber ? `${props.housenumber} ${props.street}` : props.street
        ].filter(Boolean);
        const label = String(nameParts[0] || props.city || props.town || props.county || props.state || q).trim();
        const category = classifyOsmType(props.osm_key, props.osm_value, label, props.type);
        const isArea = isAreaSearchCategory(category);
        const city = String(props.city || props.town || props.village || '').trim();
        const county = String(props.county || '').trim();
        const state = String(props.state || '').trim();
        const stateCode = resolveUsStateInfo(state)?.abbr || '';
        const country = String(props.country || '').trim();
        const subtitle = dedupeLocationSubtitle(
          [
            category !== 'city' && category !== 'town' ? city : '',
            category !== 'county' && category !== 'state' ? county : '',
            category !== 'state' ? state : '',
            category === 'state' || !state ? country : ''
          ],
          { label, fallback: country || `GLAND-${gh.toUpperCase()}`, maxParts: 3 }
        );
        const viewport =
          normalizePhotonExtent(props.extent) ||
          (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null);
        fallbackList.push({
          id: `ph-${props.osm_id || `${rLat},${rLng}`}`,
          label,
          subtitle,
          category,
          areaLabel: formatLocationCategoryBadge(category),
          isRegion: isArea || undefined,
          city: city || undefined,
          county: county || undefined,
          state: state || undefined,
          stateCode: stateCode || undefined,
          country: country || undefined,
          lat: Number(rLat.toFixed(6)),
          lng: Number(rLng.toFixed(6)),
          parcelId: `GLAND-${gh.toUpperCase()}`,
          viewport,
          distanceMeters: hasBias ? Math.round(haversineMeters(bLat, bLng, rLat, rLng)) : null,
          source: 'photon',
          _providerScore: county ? 72 : 68
        });
      }
    }

    if (Array.isArray(nomData)) {
      for (const item of nomData) {
        const rLat = Number(item.lat);
        const rLng = Number(item.lon);
        if (!Number.isFinite(rLat) || !Number.isFinite(rLng)) continue;
        const gh = encodeGeohash(rLat, rLng, 8);
        const addr = item.address && typeof item.address === 'object' ? item.address : {};
        const label = String(item.name || item.display_name || q).split(',')[0].trim();
        const category = classifyOsmType(
          item.category || item.class,
          item.type,
          label,
          item.addresstype
        );
        const isArea = isAreaSearchCategory(category);
        const city = String(addr.city || addr.town || addr.village || addr.hamlet || '').trim();
        const county = String(addr.county || addr.state_district || '').trim();
        const state = String(addr.state || addr.region || '').trim();
        const stateCode = resolveUsStateInfo(state)?.abbr || '';
        const country = String(addr.country || '').trim();
        const displayTail = String(item.display_name || '').split(',').slice(1, 5).join(',');
        const subtitle = dedupeLocationSubtitle(
          isArea
            ? [
                category !== 'city' && category !== 'town' ? city : '',
                category !== 'county' && category !== 'state' ? county : '',
                category !== 'state' ? state : '',
                category === 'state' || !state ? country : '',
                displayTail
              ]
            : [displayTail],
          { label, fallback: country || `GLAND-${gh.toUpperCase()}`, maxParts: 3 }
        );
        const viewport =
          normalizeNominatimBoundingBox(item.boundingbox) ||
          (isArea ? synthesizeFallbackViewport(rLat, rLng, category) : null);
        fallbackList.push({
          id: `nom-${item.place_id || `${rLat},${rLng}`}`,
          label: label || q,
          subtitle,
          category,
          areaLabel: formatLocationCategoryBadge(category),
          isRegion: isArea || undefined,
          city: city || undefined,
          county: county || undefined,
          state: state || undefined,
          stateCode: stateCode || undefined,
          country: country || undefined,
          lat: Number(rLat.toFixed(6)),
          lng: Number(rLng.toFixed(6)),
          parcelId: `GLAND-${gh.toUpperCase()}`,
          viewport,
          distanceMeters: hasBias ? Math.round(haversineMeters(bLat, bLng, rLat, rLng)) : null,
          source: 'nominatim',
          _providerScore: county ? 70 : 62
        });
      }
    }

    placeCandidates = fallbackList;
  }

  if (localRegionCandidates.length > 0) {
    placeCandidates = [...placeCandidates, ...localRegionCandidates];
  }

  // Rank place candidates by match quality + local proximity to current map center
  const rankedPlaces = placeCandidates
    .map((cand) => ({ ...cand, _rank: scoreCandidate(cand, q, bLat, bLng, hasBias) }))
    .sort((a, b) => b._rank - a._rank);

  const areaFamily = (cat = '') => {
    const c = String(cat || '').toLowerCase();
    return c === 'town' ? 'city' : c;
  };

  // Deduplicate place candidates within 40m (or same placeId, or same area label+kind within 22km),
  // merging richer county/viewport/landCount metadata into the winning entry.
  const dedupedPlaces = [];
  for (const cand of rankedPlaces) {
    const dupIdx = dedupedPlaces.findIndex((kept) => {
      if (cand.placeId && kept.placeId && cand.placeId === kept.placeId) return true;
      const sameLabel = String(kept.label || '').trim().toLowerCase() === String(cand.label || '').trim().toLowerCase();
      if (
        Number.isFinite(cand.lat) &&
        Number.isFinite(cand.lng) &&
        Number.isFinite(kept.lat) &&
        Number.isFinite(kept.lng)
      ) {
        const distM = haversineMeters(kept.lat, kept.lng, cand.lat, cand.lng);
        if (distM < 40) return true;
        if (
          sameLabel &&
          isAreaSearchCategory(kept.category) &&
          isAreaSearchCategory(cand.category) &&
          areaFamily(kept.category) === areaFamily(cand.category) &&
          distM < (kept.category === 'state' ? 350000 : kept.category === 'county' ? 80000 : 22000)
        ) {
          return true;
        }
        return false;
      }
      return sameLabel && areaFamily(kept.category) === areaFamily(cand.category);
    });
    if (dupIdx >= 0) {
      const kept = dedupedPlaces[dupIdx];
      const mergedCounty = kept.county || cand.county || undefined;
      const mergedState = kept.state || cand.state || undefined;
      const mergedStateCode = kept.stateCode || cand.stateCode || undefined;
      const mergedCountry = kept.country || cand.country || undefined;
      const mergedCity = kept.city || cand.city || undefined;
      const enrichedSub =
        isAreaSearchCategory(kept.category) && mergedCounty && !String(kept.subtitle || '').toLowerCase().includes(mergedCounty.toLowerCase())
          ? dedupeLocationSubtitle([mergedCounty, mergedState, kept.subtitle], {
              label: kept.label,
              fallback: kept.subtitle,
              maxParts: 3
            })
          : kept.subtitle;
      dedupedPlaces[dupIdx] = {
        ...kept,
        source:
          kept.source === 'sprayland-region' && cand.source && cand.source !== 'sprayland-region' && cand.viewport
            ? cand.source
            : kept.source,
        subtitle: enrichedSub,
        city: mergedCity,
        county: mergedCounty,
        state: mergedState,
        stateCode: mergedStateCode,
        country: mergedCountry,
        viewport:
          (kept.source !== 'sprayland-region' ? kept.viewport : null) ||
          cand.viewport ||
          kept.viewport ||
          undefined,
        landCount: Number.isFinite(Number(kept.landCount))
          ? kept.landCount
          : Number.isFinite(Number(cand.landCount))
          ? cand.landCount
          : undefined,
        sculptureCount: Number.isFinite(Number(kept.sculptureCount))
          ? kept.sculptureCount
          : Number.isFinite(Number(cand.sculptureCount))
          ? cand.sculptureCount
          : undefined
      };
      continue;
    }
    const baseEntry = {
      id: cand.id,
      placeId: cand.placeId || undefined,
      label: cand.label,
      displayTitle:
        cand.displayTitle ||
        buildRegionDisplayTitle({
          label: cand.label,
          kind: cand.category,
          state: cand.state,
          stateCode: cand.stateCode,
          subtitle: cand.subtitle
        }),
      subtitle: cand.subtitle,
      category: cand.category,
      areaLabel: cand.areaLabel || formatLocationCategoryBadge(cand.category),
      isRegion: cand.isRegion || isAreaSearchCategory(cand.category) || undefined,
      city: cand.city || undefined,
      county: cand.county || undefined,
      state: cand.state || undefined,
      stateCode: cand.stateCode || undefined,
      country: cand.country || undefined,
      lat: cand.lat,
      lng: cand.lng,
      parcelId: cand.parcelId,
      geohash: cand.geohash,
      viewport: cand.viewport || undefined,
      landCount: Number.isFinite(Number(cand.landCount)) ? cand.landCount : undefined,
      sculptureCount: Number.isFinite(Number(cand.sculptureCount)) ? cand.sculptureCount : undefined,
      requiresResolve: cand.requiresResolve ? true : undefined,
      source: cand.source || undefined,
      distanceMeters: cand.distanceMeters
    };
    dedupedPlaces.push(
      landRows.length > 0 && baseEntry.isRegion
        ? annotateLocationResultWithRegionStats(baseEntry, landRows, [])
        : baseEntry
    );
    if (dedupedPlaces.length >= maxResults) break;
  }

  const formattedLands = landMatches.slice(0, Math.min(4, maxResults)).map((l) => ({
    id: l.id,
    label: l.label,
    subtitle: l.subtitle,
    category: 'land',
    isVirtualLand: true,
    lat: l.lat,
    lng: l.lng,
    parcelId: l.parcelId,
    geohash: l.geohash,
    sculptureCount: l.sculptureCount,
    ownerUsername: l.ownerUsername,
    source: 'virtual-land',
    distanceMeters: l.distanceMeters
  }));

  // When the query explicitly targets a city/state/county/ZIP area (e.g. "mineral,ca",
  // "tehama county", "california"), surface top matching area results first so users can
  // inspect or share the whole isometric region right away, followed by matching lands.
  let merged;
  if (isAreaLikeSearchQuery(q)) {
    const reqState = expandedQuery.stateAbbr ? expandedQuery.stateAbbr.toUpperCase() : '';
    const matchesRequestedState = (p) => {
      if (!reqState) return true;
      const pState = String(p.stateCode || resolveUsStateInfo(p.state || '')?.abbr || '').toUpperCase();
      return pState === reqState;
    };
    const primaryAreas = dedupedPlaces.filter((p) => isAreaSearchCategory(p.category) && matchesRequestedState(p));
    const secondaryAreas = dedupedPlaces.filter((p) => isAreaSearchCategory(p.category) && !matchesRequestedState(p));
    const otherPlaces = dedupedPlaces.filter((p) => !isAreaSearchCategory(p.category));
    const topAreas = primaryAreas.slice(0, Math.min(3, maxResults));
    merged = [
      ...topAreas,
      ...formattedLands,
      ...primaryAreas.slice(topAreas.length),
      ...otherPlaces,
      ...secondaryAreas
    ].slice(0, maxResults);
  } else {
    const remainingPlaceSlots = Math.max(0, maxResults - formattedLands.length);
    merged = [...formattedLands, ...dedupedPlaces.slice(0, remainingPlaceSlots)];
  }

  const provider = usedGoogle
    ? formattedLands.length > 0
      ? 'google+lands'
      : 'google'
    : formattedLands.length > 0
    ? dedupedPlaces.length > 0
      ? 'fallback+lands'
      : 'lands'
    : 'fallback';

  return { query: q, results: merged, provider };
}

/**
 * Reverse-geocodes (lat, lng) into concise human-readable geographic context
 * (street/place, neighborhood, city, region, country) using Google Geocoding API first when
 * `googleMapsApiKey` is configured, with ArcGIS World Geocoder + Photon OSM fallback.
 * Never throws on upstream outage.
 */
export async function reverseGeocodeLocation({
  lat = null,
  lng = null,
  googleMapsApiKey = '',
  fetchImpl = fetch
} = {}) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (
    !Number.isFinite(nLat) ||
    !Number.isFinite(nLng) ||
    nLat < -85 ||
    nLat > 85 ||
    nLng < -180 ||
    nLng > 180
  ) {
    return {
      lat: null,
      lng: null,
      parcelId: '',
      street: '',
      neighborhood: '',
      city: '',
      region: '',
      country: '',
      shortLabel: '',
      fullLabel: ''
    };
  }

  const gh = encodeGeohash(nLat, nLng, 8);
  const parcelId = `GLAND-${gh.toUpperCase()}`;

  let street = '';
  let neighborhood = '';
  let city = '';
  let region = '';
  let country = '';
  let fullLabel = '';
  let addrType = '';
  let placeType = '';
  let osmKey = '';
  let osmValue = '';
  let housenumber = '';

  const apiKey = String(googleMapsApiKey || '').trim();
  if (apiKey) {
    const gUrl = `${GOOGLE_GEOCODE_URL}?latlng=${encodeURIComponent(
      `${nLat.toFixed(6)},${nLng.toFixed(6)}`
    )}&key=${encodeURIComponent(apiKey)}`;
    const gData = await safeFetchJson(gUrl, { Accept: 'application/json' }, 3500, fetchImpl);
    const first = gData?.status === 'OK' ? gData?.results?.[0] : null;
    if (first && Array.isArray(first.address_components)) {
      const findComp = (...types) =>
        first.address_components.find((c) => Array.isArray(c.types) && types.some((t) => c.types.includes(t)));
      const streetNum = findComp('street_number')?.short_name || '';
      const route = findComp('route')?.short_name || findComp('route')?.long_name || '';
      const poi = findComp('point_of_interest', 'establishment', 'park', 'premise')?.long_name || '';
      const nbr =
        findComp('neighborhood', 'sublocality_level_1', 'sublocality')?.long_name || '';
      const locality =
        findComp('locality', 'postal_town', 'administrative_area_level_2')?.long_name || '';
      const admin1 = findComp('administrative_area_level_1')?.short_name || '';
      const ctry = findComp('country')?.short_name || '';

      housenumber = String(streetNum || '').trim();
      street = String(
        streetNum && route ? `${streetNum} ${route}` : route || poi || ''
      ).trim();
      neighborhood = String(nbr || '').trim();
      city = String(locality || '').trim();
      region = String(admin1 || '').trim();
      country = String(ctry || '').trim();
      fullLabel = String(first.formatted_address || '').trim();
      addrType = String(first.types?.[0] || '').trim();
      placeType = String(first.types?.join(' ') || '').trim();
    }
  }

  if (!street && !city) {
    const arcgisUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?f=json&location=${encodeURIComponent(
      `${nLng.toFixed(6)},${nLat.toFixed(6)}`
    )}`;
    const photonUrl = `https://photon.komoot.io/reverse?lon=${encodeURIComponent(
      nLng.toFixed(6)
    )}&lat=${encodeURIComponent(nLat.toFixed(6))}`;

    const [arcgisData, photonData] = await Promise.all([
      safeFetchJson(arcgisUrl, { Accept: 'application/json' }, 3500, fetchImpl),
      safeFetchJson(photonUrl, { Accept: 'application/json' }, 3500, fetchImpl)
    ]);

    const addr = arcgisData?.address;
    if (addr && typeof addr === 'object') {
      const rawStreet = String(addr.Address || addr.ShortLabel || addr.PlaceName || '').trim();
      const rawCity = String(addr.City || addr.Subregion || '').trim();
      const rawRegion = String(addr.RegionAbbr || addr.Region || '').trim();
      const rawCountry = String(addr.CountryCode || addr.CntryName || '').trim();
      const rawNbr = String(addr.Neighborhood || addr.District || '').trim();
      street = rawStreet && rawStreet.toLowerCase() !== rawCity.toLowerCase() ? rawStreet : '';
      neighborhood = rawNbr && rawNbr.toLowerCase() !== rawCity.toLowerCase() ? rawNbr : '';
      city = rawCity;
      region = rawRegion;
      country = rawCountry;
      fullLabel = String(addr.LongLabel || addr.Match_addr || '').trim();
      addrType = String(addr.Addr_type || '').trim();
      placeType = String(addr.Type || '').trim();
      housenumber = String(addr.AddNum || '').trim();
    }

    const phProps = photonData?.features?.[0]?.properties;
    if (phProps && typeof phProps === 'object') {
      if (!street) {
        const phStreet = phProps.street
          ? phProps.housenumber
            ? `${phProps.housenumber} ${phProps.street}`
            : phProps.street
          : phProps.name || '';
        street = String(phStreet || '').trim();
      }
      if (!neighborhood) {
        neighborhood = String(phProps.district || phProps.locality || '').trim();
      }
      if (!city) {
        city = String(phProps.city || phProps.town || phProps.county || '').trim();
      }
      if (!region) {
        region = String(phProps.state || '').trim();
      }
      if (!country) {
        country = String(phProps.countrycode || phProps.country || '').trim();
      }
      osmKey = String(phProps.osm_key || '').trim().toLowerCase();
      osmValue = String(phProps.osm_value || '').trim().toLowerCase();
      if (!housenumber && phProps.housenumber) {
        housenumber = String(phProps.housenumber).trim();
      }
    }
  }

  const localityParts = [];
  if (neighborhood && neighborhood.toLowerCase() !== street.toLowerCase()) {
    localityParts.push(neighborhood);
  }
  if (city && !localityParts.some((p) => p.toLowerCase() === city.toLowerCase())) {
    localityParts.push(city);
  }
  if (region && !localityParts.some((p) => p.toLowerCase() === region.toLowerCase())) {
    localityParts.push(region);
  }
  if (!city && country) {
    localityParts.push(country);
  }

  const areaLine = localityParts.join(', ');
  const shortLabel =
    street && areaLine
      ? `${street} · ${areaLine}`
      : street || areaLine || fullLabel || `${nLat.toFixed(5)}, ${nLng.toFixed(5)}`;

  const envTier = classifyEnvironmentTier({
    addrType,
    placeType,
    osmKey,
    osmValue,
    street,
    housenumber,
    city,
    neighborhood
  });

  return {
    lat: Number(nLat.toFixed(6)),
    lng: Number(nLng.toFixed(6)),
    parcelId,
    street,
    neighborhood,
    city,
    region,
    country,
    shortLabel,
    fullLabel: fullLabel || shortLabel,
    addrType,
    placeType,
    osmKey,
    osmValue,
    housenumber,
    envTier
  };
}

/**
 * Deterministic, zero-cost environment classifier using Nominatim, Photon, and ArcGIS fields.
 * Seeds initial Auto ORB strictness before a physical Mobile AR Scene Scan occurs.
 *
 * @param {Record<string, any>} [signals]
 * @returns {'dense_urban' | 'suburban_plaza' | 'open_nature' | 'unknown'}
 */
export function classifyEnvironmentTier(signals = {}) {
  if (!signals || typeof signals !== 'object') return 'unknown';
  const category = String(signals.category || signals.osm_key || signals.osmKey || '').toLowerCase();
  const type = String(signals.type || signals.osm_value || signals.osmValue || '').toLowerCase();
  const addresstype = String(signals.addresstype || signals.addr_type || signals.addrType || '').toLowerCase();
  const placeType = String(signals.placeType || signals.place_type || '').toLowerCase();
  const street = String(signals.street || signals.road || '').trim();
  const housenumber = String(signals.housenumber || signals.house_number || '').trim();
  const city = String(signals.city || '').trim();
  const hay = `${category} ${type} ${addresstype} ${placeType}`.trim();

  // 1) Open nature / low-texture outdoor areas (parks, forests, beaches, meadows, water)
  if (
    category === 'natural' ||
    category === 'water' ||
    category === 'waterway' ||
    (category === 'landuse' && /^(forest|grass|meadow|farmland|orchard|vineyard|heath|scrub|conservation|recreation_ground)$/.test(type)) ||
    /^(forest|wood|water|beach|sand|wetland|grassland|heath|scrub|peak|cliff|bay|lake|river|meadow|nature_reserve)$/.test(type) ||
    /\b(forest|wood|water|river|lake|beach|meadow|trail|wilderness|nature reserve)\b/.test(hay)
  ) {
    return 'open_nature';
  }

  // 2) Suburban plazas / parks / squares / civic open spaces
  if (
    category === 'leisure' ||
    category === 'tourism' ||
    category === 'place' ||
    /^(park|plaza|square|garden|playground|pitch|stadium|pedestrian|attraction|monument|memorial|camp_site|viewpoint)$/.test(type) ||
    /^(park|plaza|square|public square|garden|recreation)$/.test(placeType) ||
    /\b(park|plaza|square|garden|promenade|campus|courtyard)\b/.test(hay)
  ) {
    return 'suburban_plaza';
  }

  // 3) Dense urban (buildings, street intersections, commercial/retail storefronts, dense addresses)
  if (
    category === 'building' ||
    category === 'shop' ||
    category === 'office' ||
    category === 'amenity' ||
    (category === 'highway' && (Boolean(street) || Boolean(city) || /^(primary|secondary|tertiary|residential|commercial|footway|pedestrian|living_street)$/.test(type))) ||
    /^(pointaddress|streetaddress|streetint|subaddress|poi)$/.test(addresstype) ||
    /^(building|house|apartments|commercial|retail|industrial|office|shop|restaurant|cafe|hotel|museum|cinema|theatre|bank)$/.test(type) ||
    (Boolean(street) && Boolean(housenumber))
  ) {
    return 'dense_urban';
  }

  // 4) Road/city present without dense building tag -> suburban_plaza
  if (street && city) {
    return 'suburban_plaza';
  }

  return 'unknown';
}

/**
 * Best-effort environment tier lookup for coordinates with strict timeout and zero-throw fallback.
 * Reuses already-fetched `geoInfo` when present so Mobile AR mints perform zero extra HTTP calls.
 */
export async function seedEnvironmentTierForCoords({
  lat = null,
  lng = null,
  geoInfo = null,
  skipRemoteLookup = false,
  timeoutMs = 1800
} = {}) {
  if (geoInfo && typeof geoInfo === 'object') {
    const direct = classifyEnvironmentTier(geoInfo);
    if (direct !== 'unknown') return direct;
  }
  if (skipRemoteLookup) return 'unknown';

  const nLat = Number(lat);
  const nLng = Number(lng);
  if (
    !Number.isFinite(nLat) ||
    !Number.isFinite(nLng) ||
    nLat < -85 ||
    nLat > 85 ||
    nLng < -180 ||
    nLng > 180
  ) {
    return 'unknown';
  }

  try {
    const photonUrl = `https://photon.komoot.io/reverse?lon=${encodeURIComponent(
      nLng.toFixed(6)
    )}&lat=${encodeURIComponent(nLat.toFixed(6))}`;
    const arcgisUrl = `https://geocode.arcgis.com/arcgis/rest/services/World/GeocodeServer/reverseGeocode?f=json&location=${encodeURIComponent(
      `${nLng.toFixed(6)},${nLat.toFixed(6)}`
    )}`;
    const [photonData, arcgisData] = await Promise.all([
      safeFetchJson(photonUrl, { Accept: 'application/json' }, timeoutMs),
      safeFetchJson(arcgisUrl, { Accept: 'application/json' }, timeoutMs)
    ]);
    const phProps = photonData?.features?.[0]?.properties || {};
    const addr = arcgisData?.address || {};
    return classifyEnvironmentTier({
      osmKey: phProps.osm_key,
      osmValue: phProps.osm_value,
      addrType: addr.Addr_type,
      placeType: addr.Type,
      street: addr.Address || phProps.street || '',
      housenumber: addr.AddNum || phProps.housenumber || '',
      city: addr.City || phProps.city || phProps.town || ''
    });
  } catch {
    return 'unknown';
  }
}
