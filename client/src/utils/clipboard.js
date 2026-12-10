import {
  isGenericLandLabel,
  resolveLandDisplayName,
  slugifyLandTitle
} from '../../../shared/landVolume.mjs';
import {
  buildRegionAppUrl,
  buildRegionOgImageUrl,
  buildRegionOgShareUrl
} from '../../../shared/regionShare.mjs';
import { API_BASE } from './api.js';

export const LOCAL_DRAFT_KEY = 'graffiland_studio_draft_v1';
export const TUTORIAL_SEEN_KEY = 'graffiland_studio_tutorial_v1';
export const WELCOME_OVERLAY_SEEN_KEY = 'graffiland_first_visit_welcome_seen_v1';
export const DIRECT_LINK_INTRO_SEEN_KEY = 'graffiland_direct_link_intro_seen_v1';
export const SPRAY_BRUSH_GUIDE_SEEN_KEY = 'graffiland_spray_brush_guide_seen_v1';
export const CAMERA_FIRST_TOOLS_SEEN_KEY = 'graffiland_camera_first_tools_seen_v1';

export function loadLocalDraft() {
  try {
    const raw = localStorage.getItem(LOCAL_DRAFT_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : null;
  } catch {
    return null;
  }
}

export function saveLocalDraft(draft) {
  try {
    localStorage.setItem(LOCAL_DRAFT_KEY, JSON.stringify(draft));
  } catch {
    // ignore storage quota errors on restricted modes
  }
}

export function clearLocalDraft() {
  try {
    localStorage.removeItem(LOCAL_DRAFT_KEY);
  } catch {
    // ignore
  }
}

export function loadBoolPreference(key, defaultValue = false) {
  try {
    const val = localStorage.getItem(key);
    if (val === '1') return true;
    if (val === '0') return false;
    return defaultValue;
  } catch {
    return defaultValue;
  }
}

export function saveBoolPreference(key, val) {
  try {
    localStorage.setItem(key, val ? '1' : '0');
  } catch {
    // ignore
  }
}

export async function copyToClipboard(text) {
  if (!text) return false;
  try {
    if (navigator.clipboard?.writeText) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    // Fallback below
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.setAttribute('readonly', '');
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
}

export function buildSculptureShareUrl(sculptureId) {
  if (typeof window === 'undefined' || !sculptureId) return '';
  const url = new URL(window.location.href);
  url.search = '';
  url.hash = '';
  url.searchParams.set('sculpture', sculptureId);
  return url.toString();
}

function sanitizeShareVersion(raw = '') {
  const clean = String(raw || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 24);
  return clean;
}

/**
 * Builds the dynamic OG share URL for a specific 3D sculpture (backed by Worker/Server
 * `/share/sculpture/:id`) so X, Facebook, Discord & iMessage render its 1200x630 PNG OG image
 * before redirecting to SPRAY.LAND. Pass `version` when sharing live updates to bust X's card cache.
 */
export function buildSculptureOgShareUrl({ sculptureId = '', version = '', apiBase = API_BASE } = {}) {
  const cleanId = String(sculptureId || '').trim();
  if (!cleanId) return '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const cleanV = sanitizeShareVersion(version);
  return `${base}/share/sculpture/${encodeURIComponent(cleanId)}${
    cleanV ? `?v=${encodeURIComponent(cleanV)}` : ''
  }`;
}

function resolveCleanShareLandName(rawName = '') {
  const candidate = resolveLandDisplayName({ customName: rawName }, { fallback: '' }).trim();
  if (!candidate || isGenericLandLabel(candidate)) return '';
  return candidate;
}

export function buildShareToXUrl({
  title = '3D Sculpture',
  landName = '',
  parcelName = '',
  sculptureId = '',
  isOwnLand = false,
  version = '',
  apiBase = API_BASE
} = {}) {
  const shareUrl =
    buildSculptureOgShareUrl({ sculptureId, version, apiBase }) || buildSculptureShareUrl(sculptureId);
  const cleanTitle = String(title || '3D Sculpture').trim() || '3D Sculpture';
  const rawLand = resolveCleanShareLandName(landName || parcelName || '');
  const hasExplicitParcelName = Boolean(resolveCleanShareLandName(parcelName || ''));
  const autoTitleDerived =
    Boolean(rawLand) &&
    !hasExplicitParcelName &&
    rawLand.toLowerCase() === `${cleanTitle} land`.toLowerCase();
  const namedLand = autoTitleDerived ? '' : rawLand;

  let text;
  if (isOwnLand) {
    text = namedLand
      ? `Check out "${cleanTitle}" on my land "${namedLand}" in 3D AR on Spray Land!`
      : `Check out "${cleanTitle}" on my land in 3D AR on Spray Land!`;
  } else {
    text = namedLand
      ? `Check out "${cleanTitle}" on "${namedLand}" in 3D AR on Spray Land!`
      : `Check out "${cleanTitle}" in 3D AR on Spray Land!`;
  }
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl)}`;
}

/**
 * Builds the dynamic OG share URL for a geographic region/area (city, county, state, or location),
 * backed by Worker/Server `/share/region` so X and social platforms render a crisp 1200x630
 * isometric region PNG preview before opening the live isometric view on SPRAY.LAND.
 */
export function buildRegionOgShareUrlForClient(region, { version = '', apiBase = API_BASE } = {}) {
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  return buildRegionOgShareUrl(region, { apiOrigin: base, version });
}

export function buildRegionOgImageUrlForClient(region, { version = '', apiBase = API_BASE } = {}) {
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  return buildRegionOgImageUrl(region, { apiOrigin: base, version });
}

export function buildRegionDirectUrl(region, { origin = '', pathname = '/' } = {}) {
  const resolvedOrigin =
    origin ||
    (typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land');
  return buildRegionAppUrl(region, { origin: resolvedOrigin, pathname });
}

/**
 * Builds the dynamic OG share URL for a land parcel (backed by Worker/Server /share/land/:parcelId
 * so X renders the property's name & custom 1200x630 PNG OG image before redirecting to SPRAY.LAND).
 * Pass `version` when sharing live updates so X's crawler fetches the latest 3D view immediately.
 */
export function buildLandOgShareUrl({
  parcelId = '',
  customName = '',
  landName = '',
  version = '',
  apiBase = API_BASE
} = {}) {
  const cleanPid = String(parcelId || '').trim().toUpperCase();
  if (!cleanPid) return '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const cleanName = resolveCleanShareLandName(customName || landName || '');
  const slug = slugifyLandTitle(cleanName);
  const cleanV = sanitizeShareVersion(version);
  const params = [];
  if (slug) params.push(`slug=${encodeURIComponent(slug)}`);
  if (cleanV) params.push(`v=${encodeURIComponent(cleanV)}`);
  return `${base}/share/land/${encodeURIComponent(cleanPid)}${
    params.length ? `?${params.join('&')}` : ''
  }`;
}

/**
 * Builds a clean X (Twitter) intent URL for sharing a Land property tag with its OG card,
 * clearly telling prospective users they can view/add to the land or have their AI agent add 3D models.
 */
export function buildLandShareToXUrl({
  parcelId = '',
  landName = '',
  customName = '',
  isOwnLand = false,
  version = '',
  apiBase = API_BASE
} = {}) {
  const namedLand = resolveCleanShareLandName(customName || landName || '');
  const shareUrl = buildLandOgShareUrl({
    parcelId,
    customName: namedLand,
    landName: namedLand,
    version,
    apiBase
  });
  const text = isOwnLand
    ? namedLand
      ? `Check out my land "${namedLand}" on Spray Land! View it in 3D, add your own art, or have your AI agent add 3D models to it:`
      : 'Check out my land on Spray Land! View it in 3D, add your own art, or have your AI agent add 3D models to it:'
    : namedLand
      ? `Check out "${namedLand}" on Spray Land! View it in 3D, add your own art, or have your AI agent add 3D models to it:`
      : 'Check out this 3D Land on Spray Land! View it in 3D, add your own art, or have your AI agent add 3D models to it:';
  return `https://twitter.com/intent/tweet?text=${encodeURIComponent(text)}&url=${encodeURIComponent(shareUrl)}`;
}

const DELETED_APPROVAL_ACTIONS = new Set(['delete_sculpture', 'remove_sculpture', 'erase_land']);

/**
 * Builds a deduplicated clipboard payload for sharing links to a batch (or single item)
 * of approved items (sculptures and/or Lands). Automatically omits deleted sculpture URLs
 * on `delete_sculpture` / `remove_sculpture` / `erase_land` actions.
 *
 * @param {Array<{
 *   action?: string,
 *   parcelId?: string,
 *   landTitle?: string,
 *   sculptureId?: string,
 *   title?: string
 * }>} [entries]
 * @param {{ apiBase?: string }} [opts]
 * @returns {{
 *   items: Array<{ kind: 'art' | 'land', label: string, url: string }>,
 *   count: number,
 *   text: string,
 *   title: string
 * }}
 */
export function buildBatchApprovalSharePayload(entries = [], { apiBase = API_BASE } = {}) {
  const list = Array.isArray(entries) ? entries : [];
  const seenUrls = new Set();
  const items = [];
  for (const raw of list) {
    if (!raw || typeof raw !== 'object') continue;
    const action = String(raw.action || '').trim().toLowerCase();
    const isDeletedArt = DELETED_APPROVAL_ACTIONS.has(action);
    const scId = isDeletedArt ? '' : String(raw.sculptureId || '').trim();
    const pid = String(raw.parcelId || '').trim();
    const landName = resolveCleanShareLandName(raw.landTitle || '');
    const rawTitle = String(raw.title || '')
      .replace(/^(?:place|mint|publish|update|delete|remove|edit)\s+/i, '')
      .replace(/^["'“”]+|["'“”]+$/g, '')
      .trim();

    if (scId) {
      const url =
        buildSculptureOgShareUrl({ sculptureId: scId, apiBase }) ||
        buildSculptureShareUrl(scId);
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        items.push({ kind: 'art', label: rawTitle || landName || 'Artwork', url });
      }
    } else if (pid) {
      const url = buildLandOgShareUrl({ parcelId: pid, customName: landName, apiBase });
      if (url && !seenUrls.has(url)) {
        seenUrls.add(url);
        items.push({ kind: 'land', label: landName || pid, url });
      }
    }
  }
  const count = items.length;
  if (count === 0) {
    return { items: [], count: 0, text: '', title: '' };
  }
  if (count === 1) {
    const only = items[0];
    return {
      items,
      count: 1,
      text: only.url,
      title: only.label ? `Copy link to "${only.label}"` : 'Copy link'
    };
  }
  const text = items
    .map((entry) => (entry.label ? `${entry.label}: ${entry.url}` : entry.url))
    .join('\n');
  return {
    items,
    count,
    text,
    title: `Copy ${count} share links`
  };
}

/**
 * Builds the `extraActions` array with an icon-only 🔗 copy-link button for
 * single or batch approval `notifySettingsSaved` toasts.
 *
 * @param {Array<{
 *   action?: string,
 *   parcelId?: string,
 *   landTitle?: string,
 *   sculptureId?: string,
 *   title?: string
 * }>} [entries]
 * @param {{ apiBase?: string }} [opts]
 */
export function buildApprovalToastCopyActions(entries = [], opts = {}) {
  const payload = buildBatchApprovalSharePayload(entries, opts);
  if (!payload.text) return [];
  return [
    {
      actionType: payload.count > 1 ? 'copy_batch_links' : 'copy_approved_link',
      emoji: '🔗',
      iconOnly: true,
      label: payload.title || 'Copy share link',
      testId: 'settings-toast-copy-links-btn',
      keepOpen: true,
      onAction: () => copyToClipboard(payload.text)
    }
  ];
}
