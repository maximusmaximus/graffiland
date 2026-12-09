import { isGenericLandLabel, resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { API_BASE } from './api.js';
import {
  buildLandOgShareUrl,
  buildSculptureOgShareUrl,
  buildSculptureShareUrl
} from './clipboard.js';

export const SHARE_HISTORY_STORAGE_KEY = 'graffiland_share_history_v1';
export const SHARE_HISTORY_UPDATED_EVENT = 'sprayland:share-history-updated';
export const SHARE_HUB_OPEN_EVENT = 'sprayland:open-share-hub';
export const MAX_SHARE_HISTORY_ITEMS = 18;

const VALID_KINDS = new Set(['land', 'sculpture', 'profile', 'snapshot', 'page']);

function getStorage() {
  try {
    if (typeof window !== 'undefined' && window.localStorage) return window.localStorage;
    if (typeof localStorage !== 'undefined') return localStorage;
  } catch {
    // ignore private browsing / quota errors
  }
  return null;
}

function normalizeUrlKey(rawUrl = '') {
  const clean = String(rawUrl || '').trim();
  if (!clean) return '';
  try {
    const parsed = new URL(clean);
    parsed.searchParams.delete('v');
    return parsed.toString().replace(/\/+$/, '').toLowerCase();
  } catch {
    return clean.toLowerCase();
  }
}

export function resolveSharePreviewImageUrl({
  kind = 'page',
  parcelId = '',
  sculptureId = '',
  previewImageUrl = '',
  version = '',
  apiBase = API_BASE
} = {}) {
  const explicit = String(previewImageUrl || '').trim();
  if (explicit) return explicit;
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const cleanV = String(version || '')
    .trim()
    .replace(/[^a-zA-Z0-9_-]/g, '')
    .slice(0, 24);
  const qs = cleanV ? `?v=${encodeURIComponent(cleanV)}` : '';
  const cleanSc = String(sculptureId || '').trim();
  const cleanPid = String(parcelId || '').trim().toUpperCase();
  if (kind === 'sculpture' && cleanSc) {
    return `${base}/api/og/sculpture/${encodeURIComponent(cleanSc)}.png${qs}`;
  }
  if (kind === 'land' && cleanPid) {
    return `${base}/api/og/land/${encodeURIComponent(cleanPid)}.png${qs}`;
  }
  return `${fallbackOrigin.replace(/\/+$/, '')}/og-image.png`;
}

function resolveCleanCaptionLandName(rawName = '') {
  const candidate = resolveLandDisplayName({ customName: rawName }, { fallback: '' }).trim();
  if (!candidate || isGenericLandLabel(candidate)) return '';
  return candidate;
}

export function buildDefaultShareCaption({
  kind = 'page',
  title = 'SPRAY.LAND',
  landName = '',
  parcelName = '',
  username = '',
  isOwnLand = false
} = {}) {
  const cleanTitle = String(title || '').trim() || 'SPRAY.LAND';
  const cleanHandle = String(username || '').trim().replace(/^@+/, '');

  if (kind === 'land') {
    if (isOwnLand) {
      return `Check out my land "${cleanTitle}" on SPRAY.LAND! View it in 3D, add your own art, or have your AI agent build on it:`;
    }
    return `Check out "${cleanTitle}" on SPRAY.LAND! View it in 3D, add your own art, or have your AI agent build on it:`;
  }
  if (kind === 'sculpture') {
    const rawLand = resolveCleanCaptionLandName(landName || parcelName || '');
    const hasExplicitParcelName = Boolean(resolveCleanCaptionLandName(parcelName || ''));
    const autoTitleDerived =
      Boolean(rawLand) &&
      !hasExplicitParcelName &&
      rawLand.toLowerCase() === `${cleanTitle} land`.toLowerCase();
    const namedLand =
      !autoTitleDerived && rawLand && rawLand.toLowerCase() !== cleanTitle.toLowerCase()
        ? rawLand
        : '';
    if (isOwnLand) {
      return namedLand
        ? `Check out "${cleanTitle}" on my land "${namedLand}" in 3D AR on SPRAY.LAND!`
        : `Check out "${cleanTitle}" on my land in 3D AR on SPRAY.LAND!`;
    }
    return namedLand
      ? `Check out "${cleanTitle}" on "${namedLand}" in 3D AR on SPRAY.LAND!`
      : `Check out "${cleanTitle}" in 3D AR on SPRAY.LAND!`;
  }
  if (kind === 'profile') {
    const label = cleanHandle ? `@${cleanHandle}` : cleanTitle;
    return `Explore ${label}'s 3D Lands & AR sculptures on SPRAY.LAND!`;
  }
  return `Check out ${cleanTitle} on SPRAY.LAND!`;
}

export function normalizeShareHubPayload(raw = {}) {
  if (!raw || typeof raw !== 'object') return null;
  const kind = VALID_KINDS.has(raw.kind) ? raw.kind : 'page';
  const parcelId = String(raw.parcelId || raw.parcel?.parcelId || '').trim().toUpperCase();
  const sculptureId = String(raw.sculptureId || raw.sculpture?.id || '').trim();
  const landName = String(
    raw.landName || raw.customName || raw.parcel?.customName || ''
  ).trim();
  const version = String(raw.version || '').trim();
  const apiBase = raw.apiBase || API_BASE;

  let shareUrl = String(raw.shareUrl || raw.url || '').trim();
  if (!shareUrl) {
    if (kind === 'sculpture' && sculptureId) {
      shareUrl =
        buildSculptureOgShareUrl({ sculptureId, version, apiBase }) ||
        buildSculptureShareUrl(sculptureId);
    } else if (kind === 'land' && parcelId) {
      shareUrl = buildLandOgShareUrl({
        parcelId,
        customName: landName,
        landName,
        version,
        apiBase
      });
    } else if (typeof window !== 'undefined' && window.location?.href) {
      shareUrl = window.location.href;
    } else {
      shareUrl = 'https://spray.land/';
    }
  }

  const title =
    String(
      raw.title ||
        raw.modelTitle ||
        raw.sculpture?.title ||
        landName ||
        parcelId ||
        'SPRAY.LAND'
    ).trim() || 'SPRAY.LAND';

  const subtitle = String(
    raw.subtitle ||
      (kind === 'sculpture' && landName
        ? landName
        : kind === 'land' && parcelId
        ? parcelId
        : raw.username
        ? `@${String(raw.username).replace(/^@+/, '')}`
        : '')
  ).trim();

  const parcelName = String(
    raw.parcelName ?? raw.sculpture?.parcelName ?? ''
  ).trim();
  const caption = String(
    raw.caption ||
      buildDefaultShareCaption({
        kind,
        title,
        landName,
        parcelName,
        username: raw.username || '',
        isOwnLand: Boolean(raw.isOwnLand)
      })
  ).trim();

  const previewImageUrl = resolveSharePreviewImageUrl({
    kind,
    parcelId,
    sculptureId,
    previewImageUrl: raw.previewImageUrl || '',
    version,
    apiBase
  });

  const allowedTabs = new Set(['x', 'instagram', 'facebook', 'whatsapp', 'telegram', 'reddit', 'qr']);
  const initialPlatform = allowedTabs.has(raw.initialPlatform) ? raw.initialPlatform : 'x';

  return {
    kind,
    title,
    subtitle,
    landName: landName || (kind === 'land' ? title : ''),
    parcelId,
    sculptureId,
    shareUrl,
    directUrl: String(raw.directUrl || '').trim(),
    previewImageUrl,
    caption,
    isOwnLand: Boolean(raw.isOwnLand),
    version,
    initialPlatform,
    onOpenInstaStory: typeof raw.onOpenInstaStory === 'function' ? raw.onOpenInstaStory : null,
    onOpenQrModal: typeof raw.onOpenQrModal === 'function' ? raw.onOpenQrModal : null,
    onShared: typeof raw.onShared === 'function' ? raw.onShared : null
  };
}

/**
 * Standard social/messaging platform share targets that pick up the OG preview card image
 * (plus guided Instagram Story/Post & QR Code).
 */
export function buildStandardPlatformShareLinks({ shareUrl = '', title = 'SPRAY.LAND', caption = '' } = {}) {
  const cleanUrl = String(shareUrl || '').trim() || 'https://spray.land/';
  const cleanTitle = String(title || 'SPRAY.LAND').trim() || 'SPRAY.LAND';
  const cleanCaption = String(caption || cleanTitle).trim();
  const encUrl = encodeURIComponent(cleanUrl);
  const encText = encodeURIComponent(cleanCaption);
  const encTitle = encodeURIComponent(cleanTitle);
  const encCombined = encodeURIComponent(`${cleanCaption} ${cleanUrl}`);

  return [
    {
      id: 'x',
      label: 'X',
      fullLabel: 'X (Twitter)',
      mode: 'link',
      href: `https://twitter.com/intent/tweet?text=${encText}&url=${encUrl}`,
      ctaLabel: 'Open X Post Composer',
      previewFormat: '16:9',
      steps: [
        'Check your live 1200×630 preview card & tweak your caption below.',
        'Click Open X Post Composer — X fetches the preview image automatically from the link.'
      ]
    },
    {
      id: 'instagram',
      label: 'Instagram',
      fullLabel: 'Instagram',
      mode: 'instagram',
      href: 'https://www.instagram.com/',
      ctaLabel: 'Open Instagram',
      previewFormat: '9:16',
      steps: [
        'Save the preview image (or launch the 9:16 Story Card) to your device.',
        'Copy the link below for your Story Link Sticker or post caption.',
        'Open Instagram and attach the saved image to your Story or Post.'
      ]
    },
    {
      id: 'facebook',
      label: 'Facebook',
      fullLabel: 'Facebook',
      mode: 'link',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encUrl}&quote=${encText}`,
      ctaLabel: 'Share on Facebook',
      previewFormat: '16:9',
      steps: [
        'Preview the rich 1200×630 card above.',
        'Open Facebook — the image & title bounce in automatically.'
      ]
    },
    {
      id: 'whatsapp',
      label: 'WhatsApp',
      fullLabel: 'WhatsApp',
      mode: 'link',
      href: `https://wa.me/?text=${encCombined}`,
      ctaLabel: 'Send via WhatsApp',
      previewFormat: '16:9',
      steps: [
        'Confirm your message and link preview above.',
        'Choose a chat in WhatsApp — the link preview card expands inline.'
      ]
    },
    {
      id: 'telegram',
      label: 'Telegram',
      fullLabel: 'Telegram',
      mode: 'link',
      href: `https://t.me/share/url?url=${encUrl}&text=${encText}`,
      ctaLabel: 'Send via Telegram',
      previewFormat: '16:9',
      steps: [
        'Confirm your caption and link preview above.',
        'Pick a channel or contact in Telegram to post with the rich card.'
      ]
    },
    {
      id: 'reddit',
      label: 'Reddit',
      fullLabel: 'Reddit',
      mode: 'link',
      href: `https://www.reddit.com/submit?url=${encUrl}&title=${encTitle}`,
      ctaLabel: 'Post to Reddit',
      previewFormat: '16:9',
      steps: [
        'Review your title and preview thumbnail above.',
        'Open Reddit to select a community and publish the link post.'
      ]
    },
    {
      id: 'qr',
      label: 'QR Code',
      fullLabel: 'QR Code',
      mode: 'qr',
      href: '',
      ctaLabel: 'Download QR Code',
      previewFormat: 'qr',
      steps: [
        'Point any phone camera at the branded QR code to jump straight to this view.',
        'Download the SVG to print on flyers, stickers, or display on screen.'
      ]
    }
  ];
}

export function loadShareHistory() {
  const storage = getStorage();
  if (!storage) return [];
  try {
    const raw = storage.getItem(SHARE_HISTORY_STORAGE_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((item) => item && typeof item === 'object' && typeof item.shareUrl === 'string' && item.shareUrl.trim())
      .slice(0, MAX_SHARE_HISTORY_ITEMS);
  } catch {
    return [];
  }
}

function saveShareHistory(items) {
  const storage = getStorage();
  if (!storage) return;
  try {
    storage.setItem(SHARE_HISTORY_STORAGE_KEY, JSON.stringify(items.slice(0, MAX_SHARE_HISTORY_ITEMS)));
    if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
      const EventCtor = window.CustomEvent || window.Event;
      if (typeof EventCtor === 'function') {
        window.dispatchEvent(new EventCtor(SHARE_HISTORY_UPDATED_EVENT));
      }
    }
  } catch {
    // ignore quota errors
  }
}

export function recordSharedItem(entry = {}, platform = 'copy') {
  const cleanUrl = String(entry.shareUrl || entry.url || '').trim();
  if (!cleanUrl) return loadShareHistory();
  const key = normalizeUrlKey(cleanUrl);
  const cleanPlatform = String(platform || 'copy').trim().toLowerCase().slice(0, 24) || 'copy';
  const existing = loadShareHistory();
  const prevMatch = existing.find((it) => normalizeUrlKey(it.shareUrl) === key);
  const rest = existing.filter((it) => normalizeUrlKey(it.shareUrl) !== key);

  const prevPlatforms = Array.isArray(prevMatch?.platforms) ? prevMatch.platforms : [];
  const mergedPlatforms = [cleanPlatform, ...prevPlatforms.filter((p) => p !== cleanPlatform)].slice(0, 6);

  const nextEntry = {
    id: prevMatch?.id || key,
    kind: VALID_KINDS.has(entry.kind) ? entry.kind : prevMatch?.kind || 'page',
    title: String(entry.title || prevMatch?.title || 'SPRAY.LAND').trim().slice(0, 80),
    subtitle: String(entry.subtitle || prevMatch?.subtitle || '').trim().slice(0, 60),
    landName: String(entry.landName || prevMatch?.landName || '').trim().slice(0, 60),
    parcelId: String(entry.parcelId || prevMatch?.parcelId || '').trim().toUpperCase(),
    sculptureId: String(entry.sculptureId || prevMatch?.sculptureId || '').trim(),
    shareUrl: cleanUrl,
    previewImageUrl: String(entry.previewImageUrl || prevMatch?.previewImageUrl || '').trim(),
    lastPlatform: cleanPlatform,
    platforms: mergedPlatforms,
    sharedAt: Number(entry.sharedAt) || Date.now()
  };

  const next = [nextEntry, ...rest].slice(0, MAX_SHARE_HISTORY_ITEMS);
  saveShareHistory(next);
  return next;
}

export function removeShareHistoryItem(shareUrlOrId = '') {
  const target = normalizeUrlKey(shareUrlOrId);
  if (!target) return loadShareHistory();
  const next = loadShareHistory().filter(
    (it) => normalizeUrlKey(it.shareUrl) !== target && String(it.id || '').toLowerCase() !== target
  );
  saveShareHistory(next);
  return next;
}

export function clearShareHistory() {
  saveShareHistory([]);
  return [];
}

export function formatShareRelativeTime(timestampMs, nowMs = Date.now()) {
  const ts = Number(timestampMs);
  if (!Number.isFinite(ts) || ts <= 0) return '';
  const diffSec = Math.max(0, Math.round((nowMs - ts) / 1000));
  if (diffSec < 45) return 'just now';
  const diffMin = Math.round(diffSec / 60);
  if (diffMin < 60) return `${diffMin}m ago`;
  const diffHr = Math.round(diffMin / 60);
  if (diffHr < 24) return `${diffHr}h ago`;
  const diffDay = Math.round(diffHr / 24);
  if (diffDay < 30) return `${diffDay}d ago`;
  return new Date(ts).toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

export function formatSharePlatformLabel(platformId = '') {
  const map = {
    x: 'X',
    instagram: 'Insta',
    facebook: 'FB',
    whatsapp: 'WA',
    telegram: 'TG',
    reddit: 'Reddit',
    qr: 'QR',
    native: 'Share',
    copy: 'Link'
  };
  return map[String(platformId || '').toLowerCase()] || 'Link';
}

/**
 * Triggers the globally mounted ShareHubModal from any React component or imperative map label.
 */
export function openShareHub(payload = {}) {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false;
  const normalized = normalizeShareHubPayload(payload);
  if (!normalized) return false;
  const CustomEventCtor = window.CustomEvent;
  if (typeof CustomEventCtor === 'function') {
    window.dispatchEvent(new CustomEventCtor(SHARE_HUB_OPEN_EVENT, { detail: normalized }));
    return true;
  }
  return false;
}
