import { decodeGeohashBounds, haversineMeters } from '../server/services/pol.mjs';
import { resolveLandDisplayName } from './landVolume.mjs';

export const US_STATES_BY_ABBR = Object.freeze({
  AL: 'Alabama',
  AK: 'Alaska',
  AZ: 'Arizona',
  AR: 'Arkansas',
  CA: 'California',
  CO: 'Colorado',
  CT: 'Connecticut',
  DE: 'Delaware',
  DC: 'District of Columbia',
  FL: 'Florida',
  GA: 'Georgia',
  HI: 'Hawaii',
  ID: 'Idaho',
  IL: 'Illinois',
  IN: 'Indiana',
  IA: 'Iowa',
  KS: 'Kansas',
  KY: 'Kentucky',
  LA: 'Louisiana',
  ME: 'Maine',
  MD: 'Maryland',
  MA: 'Massachusetts',
  MI: 'Michigan',
  MN: 'Minnesota',
  MS: 'Mississippi',
  MO: 'Missouri',
  MT: 'Montana',
  NE: 'Nebraska',
  NV: 'Nevada',
  NH: 'New Hampshire',
  NJ: 'New Jersey',
  NM: 'New Mexico',
  NY: 'New York',
  NC: 'North Carolina',
  ND: 'North Dakota',
  OH: 'Ohio',
  OK: 'Oklahoma',
  OR: 'Oregon',
  PA: 'Pennsylvania',
  RI: 'Rhode Island',
  SC: 'South Carolina',
  SD: 'South Dakota',
  TN: 'Tennessee',
  TX: 'Texas',
  UT: 'Utah',
  VT: 'Vermont',
  VA: 'Virginia',
  WA: 'Washington',
  WV: 'West Virginia',
  WI: 'Wisconsin',
  WY: 'Wyoming'
});

const US_STATE_ABBR_BY_LOWER_NAME = new Map(
  Object.entries(US_STATES_BY_ABBR).map(([abbr, name]) => [name.toLowerCase(), abbr])
);

const KNOWN_COUNTRY_WORDS = new Set([
  'usa',
  'us',
  'united states',
  'united states of america',
  'canada',
  'mexico',
  'uk',
  'united kingdom',
  'england',
  'scotland',
  'wales',
  'ireland',
  'france',
  'germany',
  'italy',
  'spain',
  'portugal',
  'netherlands',
  'belgium',
  'switzerland',
  'austria',
  'sweden',
  'norway',
  'denmark',
  'finland',
  'poland',
  'japan',
  'south korea',
  'korea',
  'china',
  'taiwan',
  'australia',
  'new zealand',
  'brazil',
  'argentina',
  'chile',
  'colombia',
  'india',
  'singapore',
  'thailand'
]);

const VALID_LOCATION_KINDS = new Set([
  'city',
  'town',
  'neighborhood',
  'county',
  'state',
  'region',
  'country',
  'postal',
  'landmark',
  'business',
  'intersection',
  'address',
  'coordinates',
  'location'
]);

export const AREA_CATEGORY_SET = new Set([
  'city',
  'town',
  'neighborhood',
  'county',
  'state',
  'region',
  'country',
  'postal'
]);

const CATEGORY_BADGE_LABELS = Object.freeze({
  city: 'City',
  town: 'Town',
  neighborhood: 'Neighborhood',
  county: 'County',
  state: 'State',
  region: 'Region',
  country: 'Country',
  postal: 'ZIP',
  landmark: 'Landmark',
  business: 'Business',
  intersection: 'Intersection',
  address: 'Address',
  coordinates: 'Coords',
  location: 'Location'
});

const FALLBACK_RADIUS_KM_BY_KIND = Object.freeze({
  country: 620,
  state: 210,
  region: 85,
  county: 36,
  city: 10.5,
  town: 7,
  postal: 5.5,
  neighborhood: 1.9,
  landmark: 0.55,
  intersection: 0.35,
  business: 0.35,
  address: 0.35,
  coordinates: 0.4,
  location: 4.5
});

function cleanText(raw = '', maxLen = 140) {
  return String(raw ?? '')
    .replace(/[\r\n\t\0]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, maxLen);
}

function escapeRegExp(str = '') {
  return String(str).replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

function fnv1aHex(str = '') {
  let h = 0x811c9dc5;
  const s = String(str || '');
  for (let i = 0; i < s.length; i += 1) {
    h ^= s.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h.toString(16).padStart(8, '0');
}

export function normalizeLocationKind(raw = '') {
  const c = String(raw || '').trim().toLowerCase();
  if (VALID_LOCATION_KINDS.has(c)) return c;
  if (c === 'municipality' || c === 'locality' || c === 'village' || c === 'hamlet') {
    return c === 'village' || c === 'hamlet' ? 'town' : 'city';
  }
  if (c === 'subregion' || c === 'subadmin' || c === 'parish' || c === 'borough') return 'county';
  if (c === 'province' || c === 'territory' || c === 'admin') return 'state';
  if (c === 'postcode' || c === 'postal_code' || c === 'zip') return 'postal';
  if (c === 'neighbourhood' || c === 'suburb' || c === 'district' || c === 'quarter') {
    return 'neighborhood';
  }
  return 'location';
}

export function isAreaSearchCategory(category = '') {
  return AREA_CATEGORY_SET.has(String(category || '').trim().toLowerCase());
}

export function isShareableLocationResult(item = null) {
  if (!item || typeof item !== 'object') return false;
  if (item.isVirtualLand || item.category === 'land' || item.category === 'parcel') return false;
  if (item.isSculpture || item.category === 'art') return false;
  const hasCoords =
    item.lat !== null &&
    item.lat !== undefined &&
    item.lat !== '' &&
    item.lng !== null &&
    item.lng !== undefined &&
    item.lng !== '' &&
    Number.isFinite(Number(item.lat)) &&
    Number.isFinite(Number(item.lng));
  return Boolean(hasCoords || item.placeId);
}

export function formatLocationCategoryBadge(category = '') {
  const clean = String(category || '').trim().toLowerCase();
  return CATEGORY_BADGE_LABELS[clean] || (clean ? `${clean[0].toUpperCase()}${clean.slice(1)}` : 'Location');
}

export function resolveUsStateInfo(raw = '') {
  const clean = cleanText(raw, 60);
  if (!clean) return null;
  const upper = clean.toUpperCase();
  if (upper.length === 2 && US_STATES_BY_ABBR[upper]) {
    return { abbr: upper, name: US_STATES_BY_ABBR[upper] };
  }
  const abbr = US_STATE_ABBR_BY_LOWER_NAME.get(clean.toLowerCase());
  if (abbr) {
    return { abbr, name: US_STATES_BY_ABBR[abbr] };
  }
  return null;
}

function canonicalSubtitleKey(part = '') {
  const lower = cleanText(part, 120).toLowerCase();
  if (!lower) return '';
  if (lower === 'usa' || lower === 'u.s.a.' || lower === 'u.s.' || lower === 'united states of america') {
    return 'country:us';
  }
  if (lower === 'united states' || lower === 'us') return 'country:us';
  const st = resolveUsStateInfo(lower);
  if (st) return `us-state:${st.abbr}`;
  return lower.replace(/\./g, '').replace(/\s+/g, ' ');
}

/**
 * Splits raw comma-separated location fragments, removes exact and state-alias duplicates
 * (and skips parts that simply repeat `label`), returning a concise human-readable subtitle.
 * Prevents outputs such as `"Mineral, California, Mineral, California"`.
 */
export function dedupeLocationSubtitle(rawParts, { label = '', fallback = '', maxParts = 4 } = {}) {
  const list = Array.isArray(rawParts) ? rawParts : [rawParts];
  const seen = new Set();
  const labelClean = cleanText(label, 120);
  const labelParts = labelClean
    .split(',')
    .map((s) => cleanText(s, 100))
    .filter(Boolean);
  for (const lp of labelParts) {
    const k = canonicalSubtitleKey(lp);
    if (k) seen.add(k);
  }

  const out = [];
  for (const entry of list) {
    if (!entry) continue;
    const pieces = String(entry)
      .split(',')
      .map((s) => cleanText(s, 100))
      .filter(Boolean);
    for (const piece of pieces) {
      const key = canonicalSubtitleKey(piece);
      if (!key || seen.has(key)) continue;
      seen.add(key);
      out.push(piece);
      if (out.length >= maxParts) return out.join(', ');
    }
  }
  if (out.length > 0) return out.join(', ');
  return cleanText(fallback, 140);
}

/**
 * Normalizes shorthand geographic queries such as `"mineral,ca"` -> `"Mineral, CA"`
 * while preserving street addresses, intersections, and multi-word queries untouched.
 */
export function expandAreaSearchQuery(rawQuery = '') {
  const trimmed = cleanText(rawQuery, 140);
  if (!trimmed) {
    return {
      trimmed: '',
      normalizedQuery: '',
      hasCommaState: false,
      placePart: '',
      stateAbbr: '',
      stateName: '',
      isExactState: false,
      isCountyQuery: false,
      isPostalQuery: false
    };
  }

  const exactState = resolveUsStateInfo(trimmed);
  if (exactState && trimmed.length > 2) {
    return {
      trimmed,
      normalizedQuery: exactState.name,
      hasCommaState: false,
      placePart: exactState.name,
      stateAbbr: exactState.abbr,
      stateName: exactState.name,
      isExactState: true,
      isCountyQuery: false,
      isPostalQuery: false
    };
  }

  const isPostalQuery = /^\d{5}(?:-\d{4})?$/.test(trimmed);
  const isCountyQuery = /\b(county|parish|borough|township|metro area|province|prefecture)\b/i.test(trimmed);

  // Match "mineral,ca" or "chico, california" or "tehama county, ca"
  const commaMatch = trimmed.match(/^([^,]{2,80}?)\s*,\s*([a-zA-Z.\s]{2,32})$/);
  if (commaMatch) {
    const placePart = cleanText(commaMatch[1], 80);
    const regionRaw = cleanText(commaMatch[2].replace(/\./g, ''), 32);
    const st = resolveUsStateInfo(regionRaw);
    if (st) {
      const hasCountyWord = /\b(county|parish|borough|township)\b/i.test(placePart);
      return {
        trimmed,
        normalizedQuery: `${placePart}, ${st.abbr}`,
        hasCommaState: true,
        placePart,
        stateAbbr: st.abbr,
        stateName: st.name,
        isExactState: false,
        isCountyQuery: hasCountyWord,
        isPostalQuery: false
      };
    }
    return {
      trimmed,
      normalizedQuery: `${placePart}, ${regionRaw}`,
      hasCommaState: KNOWN_COUNTRY_WORDS.has(regionRaw.toLowerCase()),
      placePart,
      stateAbbr: '',
      stateName: KNOWN_COUNTRY_WORDS.has(regionRaw.toLowerCase()) ? regionRaw : '',
      isExactState: false,
      isCountyQuery,
      isPostalQuery: false
    };
  }

  return {
    trimmed,
    normalizedQuery: trimmed,
    hasCommaState: false,
    placePart: trimmed,
    stateAbbr: '',
    stateName: '',
    isExactState: false,
    isCountyQuery,
    isPostalQuery
  };
}

/**
 * Returns true when a search input clearly asks for a geographic area (city+state,
 * county, full US state name, postal code, or place+country).
 */
export function isAreaLikeSearchQuery(rawQuery = '') {
  const trimmed = cleanText(rawQuery, 140);
  if (trimmed.length < 2) return false;
  if (trimmed.startsWith('@') || /^GLAND-/i.test(trimmed)) return false;
  if (/\s(&|and|\/|at|@)\s/i.test(trimmed) || /&/.test(trimmed)) return false;
  const info = expandAreaSearchQuery(trimmed);
  if (info.isExactState || info.isCountyQuery || info.isPostalQuery) return true;
  if (info.hasCommaState && !/^\d+\s+/.test(info.placePart)) return true;
  if (KNOWN_COUNTRY_WORDS.has(trimmed.toLowerCase()) && trimmed.length >= 3) return true;
  return false;
}

/**
 * Matches a search token against `haystack`, enforcing word boundaries for 2-character
 * tokens (such as US state abbreviations like `ca`, `ny`, `tx`, `or`, `in`) so queries
 * like `"mineral,ca"` do not falsely match unrelated words like `"carved"` or `"calcite"`.
 */
export function matchesSearchToken(haystackLower = '', tokenLower = '') {
  const hay = String(haystackLower || '');
  const tok = String(tokenLower || '').trim().toLowerCase();
  if (!hay || !tok) return false;
  if (tok.length <= 2 && /^[a-z0-9]+$/.test(tok)) {
    const re = new RegExp(`(?:^|[^a-z0-9])${escapeRegExp(tok)}(?:$|[^a-z0-9])`);
    return re.test(hay);
  }
  return hay.includes(tok);
}

function clampLat(v) {
  return Math.max(-85, Math.min(85, v));
}

function clampLng(v) {
  return Math.max(-180, Math.min(180, v));
}

/**
 * Normalizes a bounding box from Google Places, Google Geocode, ArcGIS `extent`,
 * Nominatim `boundingbox`, Photon `extent`, or internal `{ swLat, swLng, neLat, neLng }`.
 */
export function normalizeRegionViewport(vp) {
  if (!vp) return null;
  let swLat;
  let swLng;
  let neLat;
  let neLng;

  if (Array.isArray(vp) && vp.length === 4) {
    const nums = vp.map(Number);
    if (nums.some((n) => !Number.isFinite(n))) return null;
    // Assume [swLat, swLng, neLat, neLng] when passed internally
    [swLat, swLng, neLat, neLng] = nums;
  } else if (typeof vp === 'object') {
    swLat = Number(vp.swLat ?? vp.south ?? vp.ymin ?? vp?.low?.latitude ?? vp?.southwest?.lat);
    swLng = Number(vp.swLng ?? vp.west ?? vp.xmin ?? vp?.low?.longitude ?? vp?.southwest?.lng);
    neLat = Number(vp.neLat ?? vp.north ?? vp.ymax ?? vp?.high?.latitude ?? vp?.northeast?.lat);
    neLng = Number(vp.neLng ?? vp.east ?? vp.xmax ?? vp?.high?.longitude ?? vp?.northeast?.lng);
  } else {
    return null;
  }

  if (
    !Number.isFinite(swLat) ||
    !Number.isFinite(swLng) ||
    !Number.isFinite(neLat) ||
    !Number.isFinite(neLng)
  ) {
    return null;
  }

  const s = clampLat(Math.min(swLat, neLat));
  const n = clampLat(Math.max(swLat, neLat));
  const w = clampLng(Math.min(swLng, neLng));
  const e = clampLng(Math.max(swLng, neLng));
  if (s === n && w === e) return null;
  return {
    swLat: Number(s.toFixed(6)),
    swLng: Number(w.toFixed(6)),
    neLat: Number(n.toFixed(6)),
    neLng: Number(e.toFixed(6))
  };
}

export function normalizeNominatimBoundingBox(bbox) {
  if (!Array.isArray(bbox) || bbox.length !== 4) return null;
  const south = Number(bbox[0]);
  const north = Number(bbox[1]);
  const west = Number(bbox[2]);
  const east = Number(bbox[3]);
  return normalizeRegionViewport({ swLat: south, swLng: west, neLat: north, neLng: east });
}

export function normalizePhotonExtent(extent) {
  if (!Array.isArray(extent) || extent.length !== 4) return null;
  const west = Number(extent[0]);
  const north = Number(extent[1]);
  const east = Number(extent[2]);
  const south = Number(extent[3]);
  return normalizeRegionViewport({ swLat: south, swLng: west, neLat: north, neLng: east });
}

export function synthesizeFallbackViewport(lat, lng, category = 'city') {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || nLat < -85 || nLat > 85 || nLng < -180 || nLng > 180) {
    return null;
  }
  const kind = normalizeLocationKind(category);
  const radiusKm = FALLBACK_RADIUS_KM_BY_KIND[kind] ?? 4.5;
  const dLat = radiusKm / 111.32;
  const cosLat = Math.max(0.18, Math.cos((nLat * Math.PI) / 180));
  const dLng = Math.min(45, radiusKm / (111.32 * cosLat));
  return {
    swLat: Number(clampLat(nLat - dLat).toFixed(6)),
    swLng: Number(clampLng(nLng - dLng).toFixed(6)),
    neLat: Number(clampLat(nLat + dLat).toFixed(6)),
    neLng: Number(clampLng(nLng + dLng).toFixed(6))
  };
}

export function serializeRegionBbox(vp) {
  const norm = normalizeRegionViewport(vp);
  if (!norm) return '';
  return [
    norm.swLat.toFixed(5),
    norm.swLng.toFixed(5),
    norm.neLat.toFixed(5),
    norm.neLng.toFixed(5)
  ].join(',');
}

export function parseRegionBbox(raw = '') {
  const parts = String(raw || '')
    .split(',')
    .map((s) => Number(s.trim()));
  if (parts.length !== 4 || parts.some((n) => !Number.isFinite(n))) return null;
  const [s, w, n, e] = parts;
  if (s < -85 || n > 85 || w < -180 || e > 180) return null;
  return normalizeRegionViewport({ swLat: s, swLng: w, neLat: n, neLng: e });
}

export function buildRegionDisplayTitle(item = {}) {
  const rawName = cleanText(item.name || item.label || item.region || '', 96);
  if (!rawName) return '';
  const kind = normalizeLocationKind(item.kind || item.category || 'location');
  if (kind === 'state' || kind === 'country' || rawName.includes(',')) {
    return rawName;
  }
  const stateCode =
    cleanText(item.stateCode || item.regionAbbr || '', 12) ||
    resolveUsStateInfo(item.state || '')?.abbr ||
    '';
  if (stateCode && (kind === 'city' || kind === 'town' || kind === 'county' || kind === 'neighborhood')) {
    return cleanText(`${rawName}, ${stateCode}`, 96);
  }
  // Try pulling US state from subtitle (e.g. "Tehama County, California")
  const subParts = cleanText(item.subtitle || item.sub || '', 140)
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean);
  for (const part of subParts) {
    const st = resolveUsStateInfo(part);
    if (st && (kind === 'city' || kind === 'town' || kind === 'county' || kind === 'neighborhood')) {
      return cleanText(`${rawName}, ${st.abbr}`, 96);
    }
  }
  return rawName;
}

export function normalizeRegionSpec(raw = null) {
  if (!raw || typeof raw !== 'object') return null;
  const name = cleanText(raw.name || raw.label || raw.region || raw.area || '', 96);
  const kind = normalizeLocationKind(raw.kind || raw.category || 'location');
  const rawLat = raw.lat;
  const rawLng = raw.lng;
  const hasLatLng =
    rawLat !== null &&
    rawLat !== undefined &&
    rawLat !== '' &&
    rawLng !== null &&
    rawLng !== undefined &&
    rawLng !== '' &&
    Number.isFinite(Number(rawLat)) &&
    Number.isFinite(Number(rawLng));
  let viewport =
    normalizeRegionViewport(raw.viewport || raw.bounds || raw.bbox) ||
    (typeof raw.bbox === 'string' ? parseRegionBbox(raw.bbox) : null);

  let lat = hasLatLng ? clampLat(Number(rawLat)) : NaN;
  let lng = hasLatLng ? clampLng(Number(rawLng)) : NaN;
  if ((!Number.isFinite(lat) || !Number.isFinite(lng)) && viewport) {
    lat = (viewport.swLat + viewport.neLat) / 2;
    lng = (viewport.swLng + viewport.neLng) / 2;
  }
  if (!viewport && Number.isFinite(lat) && Number.isFinite(lng)) {
    viewport = synthesizeFallbackViewport(lat, lng, kind);
  }
  if (!name || !Number.isFinite(lat) || !Number.isFinite(lng) || !viewport) {
    return null;
  }

  const city = cleanText(raw.city || '', 64);
  const county = cleanText(raw.county || raw.subregion || '', 64);
  const state = cleanText(raw.state || '', 64);
  const stateCode = cleanText(raw.stateCode || resolveUsStateInfo(state)?.abbr || '', 12);
  const country = cleanText(raw.country || '', 64);

  const rawSub = cleanText(raw.subtitle || raw.sub || '', 140);
  const subtitle = dedupeLocationSubtitle(
    rawSub ? [rawSub] : [city && city.toLowerCase() !== name.toLowerCase() ? city : '', county, state, country],
    { label: name, maxParts: 3 }
  );

  return {
    name,
    kind,
    areaLabel: formatLocationCategoryBadge(kind),
    subtitle,
    city,
    county,
    state,
    stateCode,
    country,
    lat: Number(lat.toFixed(6)),
    lng: Number(lng.toFixed(6)),
    viewport
  };
}

function appendRegionParams(params, spec, version = '') {
  params.set('region', spec.name);
  if (spec.kind && spec.kind !== 'location') params.set('kind', spec.kind);
  if (spec.subtitle) params.set('sub', spec.subtitle);
  params.set('lat', spec.lat.toFixed(5));
  params.set('lng', spec.lng.toFixed(5));
  const bbox = serializeRegionBbox(spec.viewport);
  if (bbox) params.set('bbox', bbox);
  const cleanV = String(version || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 32);
  if (cleanV) params.set('v', cleanV);
}

export function buildRegionQueryString(rawRegion, { version = '' } = {}) {
  const spec = normalizeRegionSpec(rawRegion);
  if (!spec) return '';
  const params = new URLSearchParams();
  appendRegionParams(params, spec, version);
  return params.toString();
}

export function buildRegionAppUrl(rawRegion, { origin = 'https://spray.land', pathname = '/' } = {}) {
  const spec = normalizeRegionSpec(rawRegion);
  if (!spec) return '';
  const cleanOrigin = String(origin || 'https://spray.land').replace(/\/+$/, '');
  const cleanPath = String(pathname || '/').startsWith('/') ? pathname : `/${pathname}`;
  const qs = buildRegionQueryString(spec);
  return `${cleanOrigin}${cleanPath}?${qs}`;
}

export function buildRegionOgShareUrl(rawRegion, { apiOrigin = 'https://api.spray.land', version = '' } = {}) {
  const spec = normalizeRegionSpec(rawRegion);
  if (!spec) return '';
  const cleanOrigin = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const qs = buildRegionQueryString(spec, { version });
  return `${cleanOrigin}/share/region?${qs}`;
}

export function buildRegionOgImageUrl(rawRegion, { apiOrigin = 'https://api.spray.land', version = '' } = {}) {
  const spec = normalizeRegionSpec(rawRegion);
  if (!spec) return '';
  const cleanOrigin = String(apiOrigin || 'https://api.spray.land').replace(/\/+$/, '');
  const qs = buildRegionQueryString(spec, { version });
  return `${cleanOrigin}/api/og/region.png?${qs}`;
}

export function parseRegionFromSearchParams(searchOrParams) {
  if (!searchOrParams) return null;
  let params;
  if (typeof searchOrParams === 'string') {
    params = new URLSearchParams(searchOrParams.startsWith('?') ? searchOrParams.slice(1) : searchOrParams);
  } else if (typeof searchOrParams.get === 'function') {
    params = searchOrParams;
  } else if (typeof searchOrParams === 'object') {
    params = new URLSearchParams();
    for (const [k, v] of Object.entries(searchOrParams)) {
      if (v !== undefined && v !== null) params.set(k, String(Array.isArray(v) ? v[0] : v));
    }
  } else {
    return null;
  }

  const rawName = cleanText(params.get('region') || params.get('area') || '', 96);
  if (!rawName) return null;
  const kind = params.get('kind') || 'location';
  const sub = params.get('sub') || params.get('subtitle') || '';
  const lat = params.get('lat');
  const lng = params.get('lng');
  const bbox = parseRegionBbox(params.get('bbox') || '');
  return normalizeRegionSpec({
    name: rawName,
    kind,
    subtitle: sub,
    lat,
    lng,
    viewport: bbox
  });
}

export function resolveParcelGeoCoords(parcel) {
  if (!parcel || typeof parcel !== 'object') return null;
  const lat = Number(
    parcel?.volume?.centerLat ??
      parcel?.centerLat ??
      parcel?.center_lat ??
      parcel?.bounds?.center?.[0] ??
      parcel?.lat
  );
  const lng = Number(
    parcel?.volume?.centerLng ??
      parcel?.centerLng ??
      parcel?.center_lng ??
      parcel?.bounds?.center?.[1] ??
      parcel?.lng
  );
  if (
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    !(lat === 0 && lng === 0) &&
    lat >= -85 &&
    lat <= 85 &&
    lng >= -180 &&
    lng <= 180
  ) {
    return { lat, lng };
  }
  const gh =
    String(parcel?.geohash || '').trim().toLowerCase() ||
    String(parcel?.parcelId || parcel?.parcel_id || '')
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

/**
 * Extracts structured city / county / state / country hints from reverse-geocoded
 * `placeName` strings (e.g. `"Main St · Chico, CA"` or `"Mineral, Tehama County, California, USA"`).
 */
export function extractRegionHierarchyFromText(rawPlace = '') {
  const raw = cleanText(rawPlace, 180);
  if (!raw) return { city: '', county: '', state: '', stateCode: '', country: '' };
  // Drop leading street segment before middot ("300 E Palm Ave · Burbank, CA")
  const areaSegment = raw.includes('·') ? raw.split('·').slice(1).join(',').trim() : raw;
  const parts = areaSegment
    .split(',')
    .map((s) => cleanText(s, 72))
    .filter(Boolean);
  if (parts.length === 0) return { city: '', county: '', state: '', stateCode: '', country: '' };

  let city = '';
  let county = '';
  let state = '';
  let stateCode = '';
  let country = '';

  for (let i = parts.length - 1; i >= 0; i -= 1) {
    const seg = parts[i];
    const segNoZip = cleanText(seg.replace(/\b\d{5}(?:-\d{4})?\b/g, ''), 64);
    if (!segNoZip) continue;
    const lower = segNoZip.toLowerCase();

    if (!country && KNOWN_COUNTRY_WORDS.has(lower)) {
      country = lower === 'us' || lower === 'usa' || lower.startsWith('united states') ? 'United States' : segNoZip;
      continue;
    }
    if (!state) {
      const st = resolveUsStateInfo(segNoZip);
      if (st) {
        state = st.name;
        stateCode = st.abbr;
        if (!country) country = 'United States';
        continue;
      }
    }
    if (!county && /\b(county|parish|borough)\b/i.test(segNoZip)) {
      county = segNoZip;
      continue;
    }
    if (!city && !/^\d+\s+/.test(segNoZip) && !/^GLAND-/i.test(segNoZip)) {
      city = segNoZip;
    }
  }

  return { city, county, state, stateCode, country };
}

function collectParcelPlaceHints(parcel, parcelSculptures = []) {
  const hints = [];
  const push = (val) => {
    const clean = cleanText(val, 180);
    if (clean && !hints.includes(clean)) hints.push(clean);
  };
  push(parcel?.placeName || parcel?.place_name || '');
  const composed = [
    parcel?.city || '',
    parcel?.county || parcel?.subregion || '',
    parcel?.state || parcel?.region || '',
    parcel?.country || ''
  ]
    .map((s) => cleanText(s, 64))
    .filter(Boolean)
    .join(', ');
  push(composed);
  for (const sc of parcelSculptures || []) {
    push(sc?.placeName || sc?.place_name || '');
  }
  return hints;
}

function groupVisibleSculpturesByParcel(sculptures = []) {
  const byPid = new Map();
  for (const sc of sculptures || []) {
    if (!sc || typeof sc !== 'object' || sc.hidden) continue;
    const pid = String(sc.parcelId || sc.parcel_id || '').trim().toUpperCase();
    if (!pid) continue;
    let arr = byPid.get(pid);
    if (!arr) {
      arr = [];
      byPid.set(pid, arr);
    }
    arr.push(sc);
  }
  return byPid;
}

function expandBoundsWithPadding(swLat, swLng, neLat, neLng, kind = 'city') {
  const minHalfDeg =
    kind === 'state'
      ? 0.6
      : kind === 'county'
      ? 0.16
      : kind === 'city' || kind === 'town'
      ? 0.025
      : 0.008;
  const spanLat = Math.max(0, neLat - swLat);
  const spanLng = Math.max(0, neLng - swLng);
  const padLat = Math.max(minHalfDeg, spanLat * 0.25);
  const padLng = Math.max(minHalfDeg, spanLng * 0.25);
  return {
    swLat: Number(clampLat(swLat - padLat).toFixed(6)),
    swLng: Number(clampLng(swLng - padLng).toFixed(6)),
    neLat: Number(clampLat(neLat + padLat).toFixed(6)),
    neLng: Number(clampLng(neLng + padLng).toFixed(6))
  };
}

/**
 * Derives instant deduplicated City, County, and State area search results directly from
 * loaded SPRAY.LAND parcels and sculptures so region queries surface immediately even before
 * remote geocoding completes (or when a region contains claimed lands).
 */
export function buildLocalRegionSearchCandidates(
  parcels = [],
  sculptures = [],
  { query = '', bias = null, limit = 4 } = {}
) {
  const info = expandAreaSearchQuery(query);
  const qLower = info.trimmed.toLowerCase();
  if (qLower.length < 2 || !Array.isArray(parcels) || parcels.length === 0) return [];

  const scByPid = groupVisibleSculpturesByParcel(sculptures);
  const buckets = new Map();

  const addToBucket = (key, meta, parcel, coords, scCount, landTitle) => {
    let bucket = buckets.get(key);
    if (!bucket) {
      bucket = {
        ...meta,
        parcelIds: new Set(),
        landCount: 0,
        sculptureCount: 0,
        sumLat: 0,
        sumLng: 0,
        swLat: coords.lat,
        swLng: coords.lng,
        neLat: coords.lat,
        neLng: coords.lng,
        featuredLandNames: []
      };
      buckets.set(key, bucket);
    }
    const pid = String(parcel.parcelId || parcel.parcel_id || '').trim().toUpperCase();
    if (!pid || bucket.parcelIds.has(pid)) return;
    bucket.parcelIds.add(pid);
    bucket.landCount += 1;
    bucket.sculptureCount += scCount;
    bucket.sumLat += coords.lat;
    bucket.sumLng += coords.lng;
    bucket.swLat = Math.min(bucket.swLat, coords.lat);
    bucket.swLng = Math.min(bucket.swLng, coords.lng);
    bucket.neLat = Math.max(bucket.neLat, coords.lat);
    bucket.neLng = Math.max(bucket.neLng, coords.lng);
    if (!bucket.county && meta.county) bucket.county = meta.county;
    if (!bucket.state && meta.state) bucket.state = meta.state;
    if (!bucket.stateCode && meta.stateCode) bucket.stateCode = meta.stateCode;
    if (landTitle && bucket.featuredLandNames.length < 3 && !bucket.featuredLandNames.includes(landTitle)) {
      bucket.featuredLandNames.push(landTitle);
    }
  };

  for (const parcel of parcels) {
    if (!parcel || typeof parcel !== 'object') continue;
    const pid = String(parcel.parcelId || parcel.parcel_id || '').trim().toUpperCase();
    if (!pid) continue;
    const coords = resolveParcelGeoCoords(parcel);
    if (!coords) continue;
    const pSculptures = scByPid.get(pid) || (Array.isArray(parcel.sculptures) ? parcel.sculptures.filter((s) => s && !s.hidden) : []);
    const scCount = Math.max(Number(parcel.sculptureCount ?? parcel.sculpture_count ?? 0), pSculptures.length);
    const landTitle = resolveLandDisplayName(parcel, { defaultName: parcel.displayName || pid });
    const hints = collectParcelPlaceHints(parcel, pSculptures);
    for (const hint of hints) {
      const h = extractRegionHierarchyFromText(hint);
      if (h.city) {
        const key = `city:${h.city.toLowerCase()}|${(h.stateCode || h.state || h.country).toLowerCase()}`;
        addToBucket(
          key,
          {
            label: h.city,
            category: 'city',
            city: h.city,
            county: h.county,
            state: h.state,
            stateCode: h.stateCode,
            country: h.country
          },
          parcel,
          coords,
          scCount,
          landTitle
        );
      }
      if (h.county) {
        const key = `county:${h.county.toLowerCase()}|${(h.stateCode || h.state || h.country).toLowerCase()}`;
        addToBucket(
          key,
          {
            label: h.county,
            category: 'county',
            city: '',
            county: h.county,
            state: h.state,
            stateCode: h.stateCode,
            country: h.country
          },
          parcel,
          coords,
          scCount,
          landTitle
        );
      }
      if (h.state) {
        const key = `state:${(h.stateCode || h.state).toLowerCase()}`;
        addToBucket(
          key,
          {
            label: h.state,
            category: 'state',
            city: '',
            county: '',
            state: h.state,
            stateCode: h.stateCode,
            country: h.country || 'United States'
          },
          parcel,
          coords,
          scCount,
          landTitle
        );
      }
    }
  }

  const hasBias =
    bias != null &&
    Number.isFinite(Number(bias.lat)) &&
    Number.isFinite(Number(bias.lng));
  const bLat = hasBias ? Number(bias.lat) : NaN;
  const bLng = hasBias ? Number(bias.lng) : NaN;
  const placePartLower = info.placePart.toLowerCase();
  const normLower = info.normalizedQuery.toLowerCase();

  const matches = [];
  for (const [key, b] of buckets.entries()) {
    const labelLower = b.label.toLowerCase();
    const stateLower = b.state.toLowerCase();
    const stateAbbrLower = b.stateCode.toLowerCase();
    const countyLower = b.county.toLowerCase();
    const comboAbbr = b.stateCode ? `${labelLower}, ${stateAbbrLower}` : labelLower;
    const comboFull = b.state ? `${labelLower}, ${stateLower}` : labelLower;

    // Enforce compatible state when user explicitly entered "city, st"
    if (info.hasCommaState && info.stateAbbr) {
      if (stateAbbrLower && stateAbbrLower !== info.stateAbbr.toLowerCase()) continue;
      if (!stateAbbrLower && stateLower && stateLower !== info.stateName.toLowerCase()) continue;
    }

    let score = 0;
    if (comboAbbr === normLower || comboFull === normLower || labelLower === qLower) {
      score = 186;
    } else if (info.hasCommaState && labelLower === placePartLower) {
      score = 188;
    } else if (b.category === 'state' && info.stateAbbr && stateAbbrLower === info.stateAbbr.toLowerCase() && info.isExactState) {
      score = 184;
    } else if (info.hasCommaState && placePartLower.length >= 2 && labelLower.startsWith(placePartLower)) {
      score = 158;
    } else if (labelLower.startsWith(qLower)) {
      score = 144;
    } else if (b.category === 'county' && countyLower.replace(/\s+county$/i, '') === placePartLower && info.isCountyQuery) {
      score = 182;
    } else if (qLower.length >= 3 && (comboFull.includes(qLower) || comboAbbr.includes(normLower))) {
      score = 126;
    } else if (b.category === 'state' && qLower.length >= 3 && stateLower.startsWith(qLower)) {
      score = 140;
    }

    if (score <= 0) continue;

    // Boost richer regions with more lands
    score += Math.min(18, b.landCount * 3);
    const lat = Number((b.sumLat / b.landCount).toFixed(6));
    const lng = Number((b.sumLng / b.landCount).toFixed(6));
    const distanceMeters = hasBias ? Math.round(haversineMeters(bLat, bLng, lat, lng)) : null;
    const subtitle = dedupeLocationSubtitle([b.county, b.state, b.category === 'state' ? b.country : ''], {
      label: b.label,
      fallback: b.country || 'Region',
      maxParts: 3
    });
    const viewport = expandBoundsWithPadding(b.swLat, b.swLng, b.neLat, b.neLng, b.category);

    matches.push({
      id: `region-${key}`,
      label: b.label,
      displayTitle: buildRegionDisplayTitle({
        label: b.label,
        kind: b.category,
        state: b.state,
        stateCode: b.stateCode,
        subtitle
      }),
      subtitle,
      category: b.category,
      areaLabel: formatLocationCategoryBadge(b.category),
      isRegion: true,
      city: b.city,
      county: b.county,
      state: b.state,
      stateCode: b.stateCode,
      country: b.country,
      lat,
      lng,
      viewport,
      landCount: b.landCount,
      sculptureCount: b.sculptureCount,
      featuredLandNames: b.featuredLandNames,
      distanceMeters,
      source: 'sprayland-region',
      _providerScore: score,
      _rank: score,
      _score: score
    });
  }

  matches.sort((a, b) => b._score - a._score);
  return matches.slice(0, Math.max(1, Math.min(10, Number(limit) || 4)));
}

function rankSculpturesForRegion(sculptures = []) {
  return [...(sculptures || [])]
    .filter((s) => s && !s.hidden)
    .sort((a, b) => {
      const aHasThumb = Boolean(a.ogPreviewUrl || a.previewDataUrl || a.hasPreview);
      const bHasThumb = Boolean(b.ogPreviewUrl || b.previewDataUrl || b.hasPreview);
      const aGeom = (Array.isArray(a.voxels) && a.voxels.length > 0 ? 4 : 0) + (aHasThumb ? 3 : 0);
      const bGeom = (Array.isArray(b.voxels) && b.voxels.length > 0 ? 4 : 0) + (bHasThumb ? 3 : 0);
      if (bGeom !== aGeom) return bGeom - aGeom;
      const aVox = Number(a.voxelCount ?? a.voxel_count ?? a.voxels?.length ?? 0);
      const bVox = Number(b.voxelCount ?? b.voxel_count ?? b.voxels?.length ?? 0);
      if (bVox !== aVox) return bVox - aVox;
      const aTime = Date.parse(a.updatedAt || a.updated_at || a.createdAt || a.created_at || '') || 0;
      const bTime = Date.parse(b.updatedAt || b.updated_at || b.createdAt || b.created_at || '') || 0;
      return bTime - aTime;
    });
}

/**
 * Selects all lands inside a geographic region (using its padded viewport bounds plus a
 * compatible structured `placeName` city/county/state fallback), ranks them by richness
 * and closeness to center, attaches top key 3D objects, and returns a deterministic signature.
 */
export function filterParcelsAndObjectsInRegion({
  parcels = [],
  sculptures = [],
  region = null,
  maxFeaturedLands = 12,
  maxObjectsPerLand = 4
} = {}) {
  const spec = normalizeRegionSpec(region);
  if (!spec) {
    return {
      region: null,
      lands: [],
      totalLands: 0,
      totalArtworks: 0,
      fittedViewport: null,
      featuredLandNames: [],
      featuredObjectTitles: [],
      contentSig: 'r0-empty'
    };
  }

  const vp = spec.viewport;
  const spanLat = Math.max(0.0005, vp.neLat - vp.swLat);
  const spanLng = Math.max(0.0005, vp.neLng - vp.swLng);
  const minMargin =
    spec.kind === 'state' || spec.kind === 'country'
      ? 0.05
      : spec.kind === 'county' || spec.kind === 'region'
      ? 0.025
      : spec.kind === 'city' || spec.kind === 'town'
      ? 0.014
      : spec.kind === 'neighborhood' || spec.kind === 'postal'
      ? 0.005
      : 0.0025;
  const padLat = Math.max(minMargin, spanLat * 0.14);
  const padLng = Math.max(minMargin, spanLng * 0.14);
  const minLat = clampLat(vp.swLat - padLat);
  const maxLat = clampLat(vp.neLat + padLat);
  const minLng = clampLng(vp.swLng - padLng);
  const maxLng = clampLng(vp.neLng + padLng);

  // Extract region primary name & state hint for accurate text-hierarchy matching
  const namePrimary = cleanText(spec.name.split(',')[0], 80).toLowerCase();
  const parsedRegionHier = extractRegionHierarchyFromText(
    spec.subtitle ? `${spec.name}, ${spec.subtitle}` : spec.name
  );
  const regionStateCode = (spec.stateCode || parsedRegionHier.stateCode || '').toUpperCase();

  const scByPid = groupVisibleSculpturesByParcel(sculptures);
  const matched = [];

  for (const parcel of parcels || []) {
    if (!parcel || typeof parcel !== 'object') continue;
    const pid = String(parcel.parcelId || parcel.parcel_id || '').trim().toUpperCase();
    if (!pid) continue;
    const coords = resolveParcelGeoCoords(parcel);
    if (!coords) continue;

    const inlineSc = Array.isArray(parcel.sculptures) ? parcel.sculptures.filter((s) => s && !s.hidden) : [];
    const scList = scByPid.get(pid) || inlineSc;

    let inside =
      coords.lat >= minLat &&
      coords.lat <= maxLat &&
      coords.lng >= minLng &&
      coords.lng <= maxLng;

    if (!inside && isAreaSearchCategory(spec.kind) && namePrimary.length >= 3) {
      const hints = collectParcelPlaceHints(parcel, scList);
      for (const hint of hints) {
        const h = extractRegionHierarchyFromText(hint);
        if (regionStateCode && h.stateCode && h.stateCode.toUpperCase() !== regionStateCode) {
          continue;
        }
        if (spec.kind === 'state' && regionStateCode && h.stateCode.toUpperCase() === regionStateCode) {
          inside = true;
          break;
        }
        if (spec.kind === 'county' && h.county && h.county.toLowerCase() === namePrimary) {
          inside = true;
          break;
        }
        if ((spec.kind === 'city' || spec.kind === 'town') && h.city && h.city.toLowerCase() === namePrimary) {
          // Only trust bare city name match when state matches or distance is plausible (< 85 km)
          const distM = haversineMeters(spec.lat, spec.lng, coords.lat, coords.lng);
          if ((regionStateCode && h.stateCode.toUpperCase() === regionStateCode) || distM <= 85000) {
            inside = true;
            break;
          }
        }
      }
    }

    if (!inside) continue;

    const rankedSc = rankSculpturesForRegion(scList);
    const displayName = resolveLandDisplayName(parcel, {
      defaultName: parcel.displayName || parcel.display_name || pid
    });
    const declaredCount = Number(parcel.sculptureCount ?? parcel.sculpture_count ?? 0);
    const sculptureCount = Math.max(Number.isFinite(declaredCount) ? declaredCount : 0, rankedSc.length);
    const distanceMeters = Math.round(haversineMeters(spec.lat, spec.lng, coords.lat, coords.lng));
    const keyObjects = rankedSc.slice(0, maxObjectsPerLand);
    const keyObjectTitles = keyObjects.map((s) => cleanText(s.title || '', 48)).filter(Boolean);

    const hasVisualPreview = Boolean(
      keyObjects.some(
        (s) =>
          (Array.isArray(s.voxels) && s.voxels.length > 0) ||
          Number(s.voxelCount || 0) > 0 ||
          s.hasPreview ||
          s.ogPreviewUrl ||
          s.previewDataUrl
      ) ||
        (String(parcel.ogImageMode || 'auto').toLowerCase() !== 'logo' &&
          Boolean(parcel.ogCustomImageUrl || parcel.ogPreviewImageUrl))
    );

    matched.push({
      parcel,
      parcelId: pid,
      displayName,
      lat: Number(coords.lat.toFixed(6)),
      lng: Number(coords.lng.toFixed(6)),
      distanceMeters,
      sculptureCount,
      hasVisualPreview,
      sculptures: rankedSc,
      keyObjects,
      keyObjectTitles,
      updatedAt: String(parcel.updatedAt || parcel.updated_at || rankedSc[0]?.updatedAt || rankedSc[0]?.updated_at || '')
    });
  }

  matched.sort((a, b) => {
    const aHasArt = a.sculptureCount > 0 ? 1 : 0;
    const bHasArt = b.sculptureCount > 0 ? 1 : 0;
    if (bHasArt !== aHasArt) return bHasArt - aHasArt;
    if (b.sculptureCount !== a.sculptureCount) return b.sculptureCount - a.sculptureCount;
    const aVis = a.hasVisualPreview ? 1 : 0;
    const bVis = b.hasVisualPreview ? 1 : 0;
    if (bVis !== aVis) return bVis - aVis;
    return a.distanceMeters - b.distanceMeters;
  });

  const totalLands = matched.length;
  const totalArtworks = matched.reduce((sum, entry) => sum + entry.sculptureCount, 0);

  let fittedViewport = { ...spec.viewport };
  if (totalLands === 1) {
    const only = matched[0];
    fittedViewport = {
      swLat: Number(clampLat(only.lat - 0.0014).toFixed(6)),
      swLng: Number(clampLng(only.lng - 0.0018).toFixed(6)),
      neLat: Number(clampLat(only.lat + 0.0014).toFixed(6)),
      neLng: Number(clampLng(only.lng + 0.0018).toFixed(6))
    };
  } else if (totalLands > 1) {
    let s = Infinity;
    let w = Infinity;
    let n = -Infinity;
    let e = -Infinity;
    for (const m of matched) {
      if (m.lat < s) s = m.lat;
      if (m.lng < w) w = m.lng;
      if (m.lat > n) n = m.lat;
      if (m.lng > e) e = m.lng;
    }
    const dLat = Math.max(0.0018, (n - s) * 0.28);
    const dLng = Math.max(0.0022, (e - w) * 0.28);
    fittedViewport = {
      swLat: Number(clampLat(s - dLat).toFixed(6)),
      swLng: Number(clampLng(w - dLng).toFixed(6)),
      neLat: Number(clampLat(n + dLat).toFixed(6)),
      neLng: Number(clampLng(e + dLng).toFixed(6))
    };
  }

  const featuredLandNames = matched.slice(0, 4).map((m) => m.displayName);
  const featuredObjectTitles = [];
  for (const m of matched) {
    for (const t of m.keyObjectTitles) {
      if (t && !featuredObjectTitles.includes(t)) {
        featuredObjectTitles.push(t);
        if (featuredObjectTitles.length >= 5) break;
      }
    }
    if (featuredObjectTitles.length >= 5) break;
  }

  const basis = [
    'rv2',
    spec.name.toLowerCase(),
    spec.kind,
    serializeRegionBbox(spec.viewport),
    totalLands,
    totalArtworks,
    matched
      .slice(0, 10)
      .map(
        (m) =>
          `${m.parcelId}:${m.displayName}:${m.sculptureCount}:${m.hasVisualPreview ? 1 : 0}:${m.keyObjectTitles.slice(0, 2).join(',')}:${m.updatedAt.slice(0, 19)}`
      )
      .join('|')
  ].join('#');
  const contentSig = `rv2-${totalLands}l-${totalArtworks}a-${fnv1aHex(basis)}`;

  return {
    region: spec,
    lands: matched.slice(0, Math.max(1, maxFeaturedLands)),
    allLands: matched,
    totalLands,
    totalArtworks,
    fittedViewport,
    featuredLandNames,
    featuredObjectTitles,
    contentSig
  };
}

/**
 * Enriches a geocoded place/area result with canonical `areaLabel`, guaranteed `viewport`,
 * clean deduplicated `subtitle`, and live available `landCount` / `sculptureCount` counts.
 */
export function annotateLocationResultWithRegionStats(item, parcels = [], sculptures = []) {
  if (!isShareableLocationResult(item)) return item;
  const kind = normalizeLocationKind(item.category || 'location');
  const areaLabel = formatLocationCategoryBadge(kind);
  const isRegion = Boolean(item.isRegion || isAreaSearchCategory(kind));
  const cleanedSubtitle = dedupeLocationSubtitle([item.subtitle], {
    label: item.label || '',
    fallback: item.subtitle || '',
    maxParts: 3
  });
  const lat = Number(item.lat);
  const lng = Number(item.lng);
  const hasCoords = Number.isFinite(lat) && Number.isFinite(lng) && item.lat !== null && item.lng !== null;
  const viewport =
    normalizeRegionViewport(item.viewport) ||
    (hasCoords ? synthesizeFallbackViewport(lat, lng, kind) : null);

  let landCount = Number.isFinite(Number(item.landCount)) ? Number(item.landCount) : null;
  let sculptureCount = Number.isFinite(Number(item.sculptureCount)) ? Number(item.sculptureCount) : null;
  let featuredLandNames = Array.isArray(item.featuredLandNames) ? item.featuredLandNames : [];

  if (hasCoords && viewport && Array.isArray(parcels) && parcels.length > 0 && isRegion) {
    const match = filterParcelsAndObjectsInRegion({
      parcels,
      sculptures,
      region: {
        name: buildRegionDisplayTitle({ ...item, kind, subtitle: cleanedSubtitle }),
        kind,
        subtitle: cleanedSubtitle,
        city: item.city,
        county: item.county,
        state: item.state,
        stateCode: item.stateCode,
        country: item.country,
        lat,
        lng,
        viewport
      },
      maxFeaturedLands: 4,
      maxObjectsPerLand: 2
    });
    landCount = match.totalLands;
    sculptureCount = match.totalArtworks;
    featuredLandNames = match.featuredLandNames;
  }

  return {
    ...item,
    category: kind === 'location' ? item.category || 'address' : kind,
    areaLabel,
    isRegion,
    subtitle: cleanedSubtitle,
    displayTitle: buildRegionDisplayTitle({ ...item, kind, subtitle: cleanedSubtitle }),
    viewport: viewport || item.viewport || undefined,
    landCount,
    sculptureCount,
    featuredLandNames
  };
}

function safeParseVoxelsSample(rawJson, maxVoxels = 140) {
  if (!rawJson) return [];
  try {
    const arr = Array.isArray(rawJson) ? rawJson : JSON.parse(String(rawJson));
    if (!Array.isArray(arr) || arr.length === 0) return [];
    const step = arr.length > maxVoxels ? Math.ceil(arr.length / maxVoxels) : 1;
    const out = [];
    for (let i = 0; i < arr.length; i += step) {
      const v = arr[i];
      if (!v || typeof v !== 'object') continue;
      const x = Number(v.x);
      const y = Number(v.y);
      const z = Number(v.z);
      if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
      out.push({ x, y, z, color: typeof v.color === 'string' ? v.color : '#00f5d4' });
    }
    return out;
  } catch {
    return [];
  }
}

/**
 * Lightweight SQLite / D1 reader shared by Express (`chatDb`) and Cloudflare Worker (`d1Adapter`)
 * to query parcels & sculptures inside a requested geographic region for `/share/region` and
 * `/api/og/region.png`. Fetches voxel geometry / small inline PNG previews ONLY for the top
 * key sculptures inside matched lands so edge rendering stays fast and low-memory.
 */
export async function loadRegionLandsAndSculpturesFromDb(
  db,
  rawRegion,
  { includeGeometry = true, maxLands = 8, maxObjectsPerLand = 3, maxVoxelsPerObject = 120 } = {}
) {
  const spec = normalizeRegionSpec(rawRegion);
  if (!spec || !db || typeof db.all !== 'function') {
    return { region: spec, parcels: [], sculptures: [], matched: filterParcelsAndObjectsInRegion({ region: spec }) };
  }

  const parcelRows = await db.all(
    `SELECT
      lp.parcel_id,
      lp.geohash,
      COALESCE(lv.center_lat, lp.center_lat) AS center_lat,
      COALESCE(lv.center_lng, lp.center_lng) AS center_lng,
      COALESCE(lv.width_meters, 14) AS width_meters,
      COALESCE(lv.depth_meters, 14) AS depth_meters,
      COALESCE(lv.height_meters, 18) AS height_meters,
      COALESCE(lv.rotation_deg, 0) AS rotation_deg,
      COALESCE(pc.custom_name, '') AS custom_name,
      COALESCE(pc.curation_note, '') AS curation_note,
      COALESCE(ls.og_image_mode, 'auto') AS og_image_mode,
      CASE WHEN LENGTH(COALESCE(ls.og_custom_image_url, '')) <= 450000 THEN ls.og_custom_image_url ELSE '' END AS og_custom_image_url,
      CASE WHEN LENGTH(COALESCE(ls.og_preview_image_url, '')) <= 450000 THEN ls.og_preview_image_url ELSE '' END AS og_preview_image_url,
      COALESCE(lp.sculpture_count, 0) AS sculpture_count,
      COALESCE(lp.updated_at, '') AS updated_at,
      COALESCE(u.username, '') AS owner_username
     FROM land_parcels lp
     LEFT JOIN land_volumes lv ON lv.parcel_id = lp.parcel_id
     LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
     LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
     LEFT JOIN users u ON u.id = COALESCE(NULLIF(pc.owner_sub, ''), lp.first_claimant_sub)
     ORDER BY lp.updated_at DESC
     LIMIT 600`
  );

  const sculptureMetaRows = await db.all(
    `SELECT
      s.id,
      s.parcel_id,
      s.title,
      COALESCE(s.place_name, '') AS place_name,
      COALESCE(s.country, '') AS country,
      COALESCE(s.voxel_count, 0) AS voxel_count,
      CASE WHEN COALESCE(s.og_preview_url, '') != '' OR COALESCE(s.preview_data_url, '') != '' THEN 1 ELSE 0 END AS has_preview,
      COALESCE(s.created_at, '') AS created_at
     FROM sculptures s
     WHERE s.hidden = 0 AND s.parcel_id IS NOT NULL AND s.parcel_id != ''
     ORDER BY s.created_at DESC
     LIMIT 1200`
  );

  const parcels = (parcelRows || []).map((r) => ({
    parcelId: String(r.parcel_id || '').toUpperCase(),
    geohash: String(r.geohash || ''),
    centerLat: Number(r.center_lat),
    centerLng: Number(r.center_lng),
    customName: String(r.custom_name || ''),
    description: String(r.curation_note || ''),
    ogImageMode: String(r.og_image_mode || 'auto'),
    ogCustomImageUrl: typeof r.og_custom_image_url === 'string' ? r.og_custom_image_url : '',
    ogPreviewImageUrl: typeof r.og_preview_image_url === 'string' ? r.og_preview_image_url : '',
    sculptureCount: Number(r.sculpture_count || 0),
    ownerUsername: String(r.owner_username || ''),
    updatedAt: String(r.updated_at || ''),
    volume: {
      centerLat: Number(r.center_lat),
      centerLng: Number(r.center_lng),
      widthMeters: Number(r.width_meters || 14),
      depthMeters: Number(r.depth_meters || 14),
      heightMeters: Number(r.height_meters || 18),
      rotationDeg: Number(r.rotation_deg || 0)
    }
  }));

  const sculptures = (sculptureMetaRows || []).map((r) => ({
    id: String(r.id || ''),
    parcelId: String(r.parcel_id || '').toUpperCase(),
    title: String(r.title || ''),
    placeName: String(r.place_name || ''),
    country: String(r.country || ''),
    voxelCount: Number(r.voxel_count || 0),
    hasPreview: Boolean(r.has_preview),
    createdAt: String(r.created_at || ''),
    updatedAt: String(r.created_at || ''),
    hidden: false,
    voxels: [],
    ogPreviewUrl: '',
    previewDataUrl: ''
  }));

  const initialMatch = filterParcelsAndObjectsInRegion({
    parcels,
    sculptures,
    region: spec,
    maxFeaturedLands: maxLands,
    maxObjectsPerLand
  });

  if (includeGeometry && initialMatch.lands.length > 0) {
    const topIds = [];
    for (const landEntry of initialMatch.lands) {
      for (const obj of landEntry.keyObjects.slice(0, maxObjectsPerLand)) {
        if (obj.id && !topIds.includes(obj.id)) {
          topIds.push(obj.id);
          if (topIds.length >= 16) break;
        }
      }
      if (topIds.length >= 16) break;
    }

    if (topIds.length > 0) {
      const placeholders = topIds.map(() => '?').join(', ');
      let geomRows = [];
      try {
        geomRows = await db.all(
          `SELECT
            s.id,
            CASE WHEN LENGTH(COALESCE(s.voxels_json, '')) <= 600000 THEN s.voxels_json ELSE '' END AS voxels_json,
            CASE WHEN LENGTH(COALESCE(s.og_preview_url, '')) <= 450000 THEN s.og_preview_url ELSE '' END AS og_preview_url,
            CASE WHEN LENGTH(COALESCE(s.preview_data_url, '')) <= 450000 THEN s.preview_data_url ELSE '' END AS preview_data_url
           FROM sculptures s
           WHERE s.id IN (${placeholders})`,
          topIds
        );
      } catch {
        // Older local test SQLite DBs may omit og_preview_url / preview_data_url columns
        try {
          geomRows = await db.all(
            `SELECT
              s.id,
              CASE WHEN LENGTH(COALESCE(s.voxels_json, '')) <= 600000 THEN s.voxels_json ELSE '' END AS voxels_json
             FROM sculptures s
             WHERE s.id IN (${placeholders})`,
            topIds
          );
        } catch {
          geomRows = [];
        }
      }
      const geomById = new Map();
      for (const gr of geomRows || []) {
        geomById.set(String(gr.id || ''), gr);
      }
      for (const sc of sculptures) {
        const gr = geomById.get(sc.id);
        if (!gr) continue;
        sc.voxels = safeParseVoxelsSample(gr.voxels_json, maxVoxelsPerObject);
        sc.ogPreviewUrl = typeof gr.og_preview_url === 'string' ? gr.og_preview_url : '';
        sc.previewDataUrl = typeof gr.preview_data_url === 'string' ? gr.preview_data_url : '';
      }
    }
  }

  return {
    region: spec,
    parcels,
    sculptures,
    matched: filterParcelsAndObjectsInRegion({
      parcels,
      sculptures,
      region: spec,
      maxFeaturedLands: maxLands,
      maxObjectsPerLand
    })
  };
}
