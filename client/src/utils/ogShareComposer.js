import lockupTransparent from '../../../brand/svg/sprayland-lockup-transparent.svg';
import {
  computeLandOgContentSig,
  computeSculptureOgContentSig,
  formatOgLandDimensions,
  isLandSculptureListReadyForOg,
  normalizeLandOgImageMode,
  OG_IMAGE_HEIGHT,
  OG_IMAGE_WIDTH,
  OG_SAFE_ZONES,
  resolveOgCreatorLabel
} from '../../../shared/landOgImage.mjs';

export { isLandSculptureListReadyForOg };
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { api, API_BASE, getStoredToken } from './api.js';
import { renderLandOgWebglShot } from './landPreviewRenderer.js';

export const LAND_OG_SYNCED_EVENT = 'sprayland:land-og-synced';

export const RECOMMENDED_OG_DIMENSIONS = {
  width: OG_IMAGE_WIDTH,
  height: OG_IMAGE_HEIGHT,
  ratioLabel: '1.91:1'
};

let cachedLogoImgPromise = null;
const syncedLandOgKeys = new Set();
const inflightLandOgSyncs = new Map();
const cachedLandOgCompositions = new Map();
const MAX_CACHED_OG_COMPOSITIONS = 16;

function rememberLandOgComposition(syncKey, entry) {
  if (!syncKey || !entry) return;
  if (cachedLandOgCompositions.has(syncKey)) {
    cachedLandOgCompositions.delete(syncKey);
  }
  cachedLandOgCompositions.set(syncKey, entry);
  while (cachedLandOgCompositions.size > MAX_CACHED_OG_COMPOSITIONS) {
    const oldestKey = cachedLandOgCompositions.keys().next().value;
    cachedLandOgCompositions.delete(oldestKey);
  }
}

export function getCachedLandOgComposition(parcelId = '', liveSig = '') {
  const pid = String(parcelId || '').trim().toUpperCase();
  const sig = String(liveSig || '').trim();
  if (!pid || !sig) return null;
  return cachedLandOgCompositions.get(`${pid}:${sig}`) || null;
}

export function recordSyncedLandOgComposition(parcelId = '', liveSig = '', entry = null) {
  const pid = String(parcelId || '').trim().toUpperCase();
  const sig = String(liveSig || '').trim();
  if (!pid || !sig || !entry) return;
  const syncKey = `${pid}:${sig}`;
  syncedLandOgKeys.add(syncKey);
  rememberLandOgComposition(syncKey, { ...entry, liveSig: sig });
  if (typeof window !== 'undefined' && typeof window.dispatchEvent === 'function') {
    const EventCtor = window.CustomEvent || window.Event;
    if (typeof EventCtor === 'function') {
      try {
        window.dispatchEvent(
          new EventCtor(LAND_OG_SYNCED_EVENT, {
            detail: { parcelId: pid, liveSig: sig, ...entry }
          })
        );
      } catch {
        // ignore restricted environments
      }
    }
  }
}

export function clearLandOgSyncCacheForTests() {
  syncedLandOgKeys.clear();
  inflightLandOgSyncs.clear();
  cachedLandOgCompositions.clear();
}

function loadImage(src) {
  if (typeof Image === 'undefined' || !src) return Promise.resolve(null);
  return new Promise((resolve) => {
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = () => resolve(null);
    img.src = src;
  });
}

function getOfficialLogoImage() {
  if (!cachedLogoImgPromise) {
    cachedLogoImgPromise = loadImage(lockupTransparent).then((img) => {
      if (!img) cachedLogoImgPromise = null;
      return img;
    });
  }
  return cachedLogoImgPromise;
}

function traceRoundedRect(ctx, x, y, w, h, radius) {
  const r = Math.max(0, Math.min(radius, w / 2, h / 2));
  ctx.beginPath();
  ctx.moveTo(x + r, y);
  ctx.lineTo(x + w - r, y);
  ctx.quadraticCurveTo(x + w, y, x + w, y + r);
  ctx.lineTo(x + w, y + h - r);
  ctx.quadraticCurveTo(x + w, y + h, x + w - r, y + h);
  ctx.lineTo(x + r, y + h);
  ctx.quadraticCurveTo(x, y + h, x, y + h - r);
  ctx.lineTo(x, y + r);
  ctx.quadraticCurveTo(x, y, x + r, y);
  ctx.closePath();
}

function fitCanvasText(ctx, rawText, maxWidth) {
  const clean = String(rawText || '')
    .replace(/\s+/g, ' ')
    .trim();
  if (!clean) return '';
  if (ctx.measureText(clean).width <= maxWidth) return clean;
  const ell = '…';
  let lo = 1;
  let hi = clean.length;
  let best = ell;
  while (lo <= hi) {
    const mid = (lo + hi) >>> 1;
    const cand = `${clean.slice(0, mid).trimEnd()}${ell}`;
    if (ctx.measureText(cand).width <= maxWidth) {
      best = cand;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
}

/**
 * Draws cover-cropped background image onto the target canvas rect without distortion.
 */
function drawCoverImage(ctx, img, width, height) {
  const iw = img.naturalWidth || img.width || width;
  const ih = img.naturalHeight || img.height || height;
  if (!iw || !ih) return;
  const targetRatio = width / height;
  const srcRatio = iw / ih;
  let sx = 0;
  let sy = 0;
  let sw = iw;
  let sh = ih;
  if (srcRatio > targetRatio) {
    sw = ih * targetRatio;
    sx = (iw - sw) / 2;
  } else {
    sh = iw / targetRatio;
    sy = (ih - sh) / 2;
  }
  ctx.drawImage(img, sx, sy, sw, sh, 0, 0, width, height);
}

/**
 * Draws full-frame contained image framed inside the unobstructed showcase stage
 * (below the top header and above X.com's 98px bottom safe-zone) without chopping tall
 * or wide 3D models, layered cleanly over a softly dimmed cover backdrop.
 */
function drawContainImageWithBackdrop(ctx, img, width, height, { hasHeader = true } = {}) {
  const iw = img.naturalWidth || img.width || width;
  const ih = img.naturalHeight || img.height || height;
  if (!iw || !ih) return;

  // Ambient darkened cover fill so side margins harmonize smoothly with the 3D artwork
  ctx.save();
  try {
    ctx.filter = 'blur(18px) brightness(0.36)';
  } catch {
    // ignore if CanvasRenderingContext2D.filter unsupported
  }
  drawCoverImage(ctx, img, width, height);
  ctx.restore();

  ctx.fillStyle = 'rgba(5, 9, 20, 0.5)';
  ctx.fillRect(0, 0, width, height);

  const scaleY = height / OG_IMAGE_HEIGHT;
  const padX = Math.round(width * 0.05);
  const topY = hasHeader ? Math.round((OG_SAFE_ZONES.topHeaderBottomY + 6) * scaleY) : Math.round(height * 0.04);
  const bottomY = hasHeader
    ? Math.round((OG_SAFE_ZONES.bottomSafeTopY - 4) * scaleY)
    : Math.round(height * 0.96);
  const availW = Math.max(1, width - padX * 2);
  const availH = Math.max(1, bottomY - topY);
  const scale = Math.min(availW / iw, availH / ih);
  const drawW = iw * scale;
  const drawH = ih * scale;
  const dx = (width - drawW) / 2;
  const dy = topY + (availH - drawH) / 2;
  ctx.drawImage(img, 0, 0, iw, ih, dx, dy, drawW, drawH);
}

/**
 * Builds structured header descriptor (`title`, `chips`, `accentColor`) for a Land OG card.
 */
export function buildLandOgHeaderInfo(parcel, sculptures = [], { unitSystem = 'imperial' } = {}) {
  if (!parcel) return null;
  const title = resolveLandDisplayName(parcel, { fallback: 'Land' });
  const visible = Array.isArray(sculptures) ? sculptures.filter((s) => s && !s.hidden) : [];
  const count = visible.length > 0 ? visible.length : Math.max(0, Number(parcel.sculptureCount || 0));
  const isFrozen = Boolean(parcel.frozen || parcel.isFrozen);
  const isPermanent = Boolean(
    parcel.stewardStatus === 'permanent' || parcel.landDeed || parcel.hadHumanInteraction
  );
  const accentColor = isFrozen ? '#7dd3fc' : isPermanent ? '#00f5d4' : '#ff388a';
  const creatorLabel = resolveOgCreatorLabel(parcel);
  const dimText = formatOgLandDimensions(parcel.volume, { unitSystem });
  const deedToken = parcel.landDeed?.tokenId ?? parcel.landDeed?.token_id ?? null;

  const chips = [];
  if (creatorLabel) {
    chips.push({
      text: creatorLabel,
      bg: 'rgba(32, 24, 12, 0.84)',
      border: 'rgba(255, 209, 102, 0.52)',
      color: '#ffe294'
    });
  }
  chips.push({
    text: count > 0 ? `${count} 3D Artwork${count === 1 ? '' : 's'}` : 'Open for 3D Art',
    dot: isFrozen ? '#7dd3fc' : '#00f5d4',
    bg: 'rgba(8, 26, 36, 0.84)',
    border: isFrozen ? 'rgba(125, 211, 252, 0.48)' : 'rgba(0, 245, 212, 0.48)',
    color: '#a4faee'
  });
  if (dimText) {
    chips.push({
      text: dimText,
      bg: 'rgba(12, 20, 38, 0.82)',
      border: 'rgba(148, 163, 184, 0.36)',
      color: '#d6e0f0'
    });
  }
  if (deedToken !== null && deedToken !== undefined && String(deedToken).trim() !== '') {
    chips.push({
      text: `Deed #${String(deedToken).trim()}`,
      bg: 'rgba(10, 32, 26, 0.84)',
      border: 'rgba(52, 211, 153, 0.48)',
      color: '#a7f3d0'
    });
  } else if (isFrozen) {
    chips.push({
      text: 'Frozen',
      bg: 'rgba(12, 28, 46, 0.84)',
      border: 'rgba(125, 211, 252, 0.5)',
      color: '#bae6fd'
    });
  }
  return { title, chips, accentColor };
}

/**
 * Builds structured header descriptor (`title`, `chips`, `accentColor`) for a Sculpture OG card.
 */
export function buildSculptureOgHeaderInfo(sculpture, parcel = null) {
  if (!sculpture) return null;
  const title = String(sculpture.title || '3D Artwork').trim() || '3D Artwork';
  const landName = resolveLandDisplayName(
    {
      customName: parcel?.customName || sculpture.parcelName || '',
      displayName: parcel?.displayName || sculpture.landDisplayName || '',
      firstSculptureTitle: parcel?.firstSculptureTitle || title,
      placeName: parcel?.placeName || sculpture.placeName || ''
    },
    { fallback: '' }
  );
  const creatorLabel = resolveOgCreatorLabel(sculpture);
  const fmt = String(sculpture.customModel?.format || '').trim().toUpperCase();
  const voxCount = Number(sculpture.voxelCount || sculpture.voxels?.length || 0);
  const kindLabel =
    sculpture.modelType === 'custom-3d' || fmt
      ? `${fmt || 'GLB'} 3D Model`
      : voxCount > 0
        ? `${voxCount.toLocaleString('en-US')} Voxels`
        : '3D AR Artwork';

  const chips = [];
  if (landName && landName.toUpperCase() !== 'SPRAY.LAND') {
    chips.push({
      text: `on ${landName}`,
      dot: '#ff3e7f',
      bg: 'rgba(28, 12, 30, 0.84)',
      border: 'rgba(255, 62, 127, 0.48)',
      color: '#ffcce0'
    });
  }
  if (creatorLabel) {
    chips.push({
      text: creatorLabel,
      bg: 'rgba(32, 24, 12, 0.84)',
      border: 'rgba(255, 209, 102, 0.5)',
      color: '#ffe294'
    });
  }
  chips.push({
    text: kindLabel,
    dot: '#00f5d4',
    bg: 'rgba(8, 26, 36, 0.84)',
    border: 'rgba(0, 245, 212, 0.46)',
    color: '#a4faee'
  });
  return { title, chips, accentColor: '#00f5d4' };
}

function drawTopRightLogoPill(ctx, logoImg, width) {
  const s = width / OG_IMAGE_WIDTH;
  const pillW = Math.round(306 * s);
  const pillH = Math.round(58 * s);
  const pillX = width - Math.round(38 * s) - pillW;
  const pillY = Math.round(28 * s);
  const rad = Math.round(16 * s);

  ctx.save();
  ctx.shadowColor = 'rgba(2, 5, 14, 0.65)';
  ctx.shadowBlur = Math.round(18 * s);
  ctx.shadowOffsetY = Math.round(4 * s);
  traceRoundedRect(ctx, pillX, pillY, pillW, pillH, rad);
  ctx.fillStyle = 'rgba(7, 13, 28, 0.84)';
  ctx.fill();
  ctx.restore();

  traceRoundedRect(ctx, pillX, pillY, pillW, pillH, rad);
  ctx.strokeStyle = 'rgba(0, 245, 212, 0.38)';
  ctx.lineWidth = Math.max(1, 1.4 * s);
  ctx.stroke();

  // Subtle top glass edge specular
  ctx.beginPath();
  ctx.moveTo(pillX + Math.round(18 * s), pillY + 1.5 * s);
  ctx.lineTo(pillX + pillW - Math.round(18 * s), pillY + 1.5 * s);
  ctx.strokeStyle = 'rgba(255, 255, 255, 0.16)';
  ctx.lineWidth = 1;
  ctx.stroke();

  if (logoImg && (logoImg.naturalWidth || logoImg.width) > 0) {
    const iw = logoImg.naturalWidth || logoImg.width;
    const ih = logoImg.naturalHeight || logoImg.height || iw * 0.18;
    const maxW = pillW - Math.round(34 * s);
    const maxH = pillH - Math.round(18 * s);
    const scale = Math.min(maxW / iw, maxH / ih);
    const drawW = iw * scale;
    const drawH = ih * scale;
    const drawX = pillX + (pillW - drawW) / 2;
    const drawY = pillY + (pillH - drawH) / 2;
    ctx.drawImage(logoImg, drawX, drawY, drawW, drawH);
  } else {
    ctx.save();
    ctx.font = `800 ${Math.round(20 * s)}px "Audiowide", system-ui, sans-serif`;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillStyle = '#ffffff';
    ctx.fillText('SPRAY.LAND', pillX + pillW / 2, pillY + pillH / 2 + 1);
    ctx.restore();
  }
  return pillX;
}

/**
 * Renders the crisp official SPRAY.LAND 1200x630 Open Graph & X.com preview image:
 *  - `mode: 'logo'` -> pure SPRAY.LAND brand backdrop + hero centered official SVG lockup
 *  - `mode: 'auto'` -> unobstructed best-angled 3D land/sculpture shot with a cleanly organized
 *    top header (title + formatted chips on left, official SPRAY.LAND lockup pill on right)
 *    and a clear 98px bottom safe-zone for X.com's title overlay bar.
 *  - `mode: 'custom'` -> owner's custom cover photo with the real SPRAY.LAND lockup pill in the
 *    top-right (plus optional subtle title/chips top-left) so the center photo stays unobstructed.
 */
export async function composeBrandedOgPng({
  backgroundDataUrl = '',
  mode = 'auto',
  fitMode = 'cover',
  title = '',
  chips = null,
  accentColor = '',
  parcel = null,
  sculptures = [],
  sculpture = null,
  unitSystem = 'imperial',
  width = OG_IMAGE_WIDTH,
  height = OG_IMAGE_HEIGHT
} = {}) {
  if (typeof document === 'undefined') return '';
  let canvas;
  let ctx;
  try {
    canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;
    ctx = canvas.getContext('2d');
  } catch {
    return '';
  }
  if (!ctx) return '';

  const effectiveMode = normalizeLandOgImageMode(mode);
  const s = width / OG_IMAGE_WIDTH;

  // Derive header metadata when parcel or sculpture objects are supplied
  let headerInfo = null;
  if (title || (Array.isArray(chips) && chips.length > 0)) {
    headerInfo = {
      title: String(title || '').trim(),
      chips: Array.isArray(chips) ? chips : [],
      accentColor: accentColor || '#00f5d4'
    };
  } else if (sculpture) {
    headerInfo = buildSculptureOgHeaderInfo(sculpture, parcel);
  } else if (parcel) {
    headerInfo = buildLandOgHeaderInfo(parcel, sculptures, { unitSystem });
  }
  const resolvedAccent = accentColor || headerInfo?.accentColor || '#00f5d4';

  // 1) Base deep midnight studio backdrop
  const bgGrad = ctx.createLinearGradient(0, 0, width * 0.45, height);
  bgGrad.addColorStop(0, '#050914');
  bgGrad.addColorStop(0.55, '#0c162e');
  bgGrad.addColorStop(1, '#050914');
  ctx.fillStyle = bgGrad;
  ctx.fillRect(0, 0, width, height);

  const hasBackground = effectiveMode !== 'logo' && Boolean(backgroundDataUrl);
  let drewBackground = false;
  if (hasBackground) {
    const bgImg = await loadImage(backgroundDataUrl);
    if (bgImg) {
      if (fitMode === 'contain') {
        drawContainImageWithBackdrop(ctx, bgImg, width, height, {
          hasHeader: Boolean(headerInfo?.title || effectiveMode !== 'logo')
        });
      } else {
        drawCoverImage(ctx, bgImg, width, height);
      }
      drewBackground = true;
    }
  }

  const logoImg = await getOfficialLogoImage();

  if (!drewBackground) {
    // Logo-only brand backdrop with subtle atmospheric teal/magenta glow orbs
    const tealGlow = ctx.createRadialGradient(
      width * 0.5,
      height * 0.48,
      10,
      width * 0.5,
      height * 0.48,
      width * 0.44
    );
    tealGlow.addColorStop(0, 'rgba(0, 245, 212, 0.16)');
    tealGlow.addColorStop(1, 'rgba(0, 245, 212, 0)');
    ctx.fillStyle = tealGlow;
    ctx.fillRect(0, 0, width, height);

    const pinkGlow = ctx.createRadialGradient(
      width * 0.18,
      height * 0.18,
      10,
      width * 0.18,
      height * 0.18,
      width * 0.4
    );
    pinkGlow.addColorStop(0, 'rgba(255, 48, 136, 0.14)');
    pinkGlow.addColorStop(1, 'rgba(255, 48, 136, 0)');
    ctx.fillStyle = pinkGlow;
    ctx.fillRect(0, 0, width, height);

    traceRoundedRect(ctx, 18 * s, 18 * s, width - 36 * s, height - 36 * s, 22 * s);
    ctx.strokeStyle = 'rgba(0, 245, 212, 0.28)';
    ctx.lineWidth = Math.max(1.2, 1.6 * s);
    ctx.stroke();

    if (logoImg && (logoImg.naturalWidth || logoImg.width) > 0) {
      const iw = logoImg.naturalWidth || logoImg.width;
      const ih = logoImg.naturalHeight || logoImg.height || iw * 0.18;
      const targetW = width * 0.58;
      const targetH = Math.min(height * 0.34, (targetW * ih) / iw);
      const drawW = (targetH * iw) / ih;
      const drawX = (width - drawW) / 2;
      const drawY = height * 0.455 - targetH / 2;
      ctx.save();
      ctx.shadowColor = 'rgba(2, 5, 14, 0.85)';
      ctx.shadowBlur = 26 * s;
      ctx.shadowOffsetY = 6 * s;
      ctx.drawImage(logoImg, drawX, drawY, drawW, targetH);
      ctx.restore();

      ctx.save();
      ctx.font = `600 ${Math.round(17 * s)}px "Audiowide", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'top';
      ctx.fillStyle = 'rgba(148, 242, 228, 0.9)';
      ctx.fillText('3D AR GRAFFITI · 3D LANDS', width / 2, drawY + targetH + Math.round(28 * s));
      ctx.restore();
    } else {
      ctx.save();
      ctx.font = `900 ${Math.round(height * 0.1)}px "Audiowide", system-ui, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillStyle = '#ffffff';
      ctx.fillText('SPRAY.LAND', width / 2, height * 0.46);
      ctx.restore();
    }
  } else {
    // 2) Subtle top header fade & bottom X.com safe-zone fade — CENTER ARTWORK STAYS 100% CLEAR!
    const topScrim = ctx.createLinearGradient(0, 0, 0, Math.round(150 * s));
    topScrim.addColorStop(0, 'rgba(4, 8, 18, 0.88)');
    topScrim.addColorStop(0.62, 'rgba(4, 8, 18, 0.46)');
    topScrim.addColorStop(1, 'rgba(4, 8, 18, 0)');
    ctx.fillStyle = topScrim;
    ctx.fillRect(0, 0, width, Math.round(150 * s));

    const botStart = Math.round(505 * (height / OG_IMAGE_HEIGHT));
    const botScrim = ctx.createLinearGradient(0, botStart, 0, height);
    botScrim.addColorStop(0, 'rgba(4, 8, 18, 0)');
    botScrim.addColorStop(1, 'rgba(4, 8, 18, 0.58)');
    ctx.fillStyle = botScrim;
    ctx.fillRect(0, botStart, width, height - botStart);

    // 3) Top-right official SPRAY.LAND lockup inside frosted dark-glass pill
    const pillX = drawTopRightLogoPill(ctx, logoImg, width);

    // 4) Top-left organized title + formatted metadata chips (skip clutter if no metadata passed)
    if (headerInfo?.title) {
      const hasChips = Array.isArray(headerInfo.chips) && headerInfo.chips.length > 0;
      const barX = Math.round(40 * s);
      const barY = Math.round(27 * s);
      const barH = Math.round((hasChips ? 74 : 50) * s);

      ctx.save();
      ctx.shadowColor = resolvedAccent;
      ctx.shadowBlur = 12 * s;
      traceRoundedRect(ctx, barX, barY, Math.max(3, 5 * s), barH, 3 * s);
      ctx.fillStyle = resolvedAccent;
      ctx.fill();
      ctx.restore();

      const titleX = Math.round(58 * s);
      const maxTitleW = Math.max(120, pillX - titleX - Math.round(26 * s));
      let titleSize = Math.round(39 * s);
      for (const cand of [39, 35, 31, 28, 25]) {
        const px = Math.round(cand * s);
        ctx.font = `700 ${px}px "Audiowide", "Space Grotesk", system-ui, sans-serif`;
        if (ctx.measureText(headerInfo.title).width <= maxTitleW) {
          titleSize = px;
          break;
        }
        titleSize = px;
      }
      ctx.save();
      ctx.font = `700 ${titleSize}px "Audiowide", "Space Grotesk", system-ui, sans-serif`;
      const fittedTitle = fitCanvasText(ctx, headerInfo.title, maxTitleW);
      ctx.textAlign = 'left';
      ctx.textBaseline = 'top';
      ctx.shadowColor = 'rgba(2, 5, 14, 0.85)';
      ctx.shadowBlur = 12 * s;
      ctx.shadowOffsetY = 3 * s;
      ctx.fillStyle = '#f8fbff';
      const titleY = hasChips
        ? Math.round(25 * s + (39 * s - titleSize) * 0.35)
        : Math.round(32 * s);
      ctx.fillText(fittedTitle, titleX, titleY);
      ctx.restore();

      if (hasChips) {
        const chipY = Math.round(75 * s);
        const chipH = Math.round(27 * s);
        const chipFontPx = Math.round(13 * s);
        const maxRowRight = pillX - Math.round(18 * s);
        let curX = titleX;

        ctx.save();
        ctx.font = `600 ${chipFontPx}px "Audiowide", system-ui, -apple-system, sans-serif`;
        ctx.textAlign = 'left';
        ctx.textBaseline = 'middle';

        for (const chip of headerInfo.chips) {
          if (!chip?.text) continue;
          const padX = Math.round(11 * s);
          const dotExtra = chip.dot ? Math.round(12 * s) : 0;
          const remaining = maxRowRight - curX;
          if (remaining < 64 * s) break;
          const label = fitCanvasText(ctx, chip.text, remaining - padX * 2 - dotExtra);
          if (!label) continue;
          const chipW = Math.ceil(ctx.measureText(label).width + padX * 2 + dotExtra);
          if (curX + chipW > maxRowRight) break;

          traceRoundedRect(ctx, curX, chipY, chipW, chipH, Math.round(13 * s));
          ctx.fillStyle = chip.bg || 'rgba(12, 20, 38, 0.82)';
          ctx.fill();
          ctx.strokeStyle = chip.border || 'rgba(148, 163, 184, 0.36)';
          ctx.lineWidth = Math.max(1, 1.1 * s);
          ctx.stroke();

          if (chip.dot) {
            ctx.beginPath();
            ctx.arc(curX + padX + 3 * s, chipY + chipH / 2, 3.2 * s, 0, Math.PI * 2);
            ctx.fillStyle = chip.dot;
            ctx.fill();
          }

          ctx.fillStyle = chip.color || '#e2e8f0';
          ctx.fillText(label, curX + padX + dotExtra, chipY + chipH / 2 + 0.5);
          curX += chipW + Math.round(8 * s);
        }
        ctx.restore();
      }
    }

    // Crisp outer glass border
    traceRoundedRect(ctx, 14 * s, 14 * s, width - 28 * s, height - 28 * s, 20 * s);
    ctx.strokeStyle = 'rgba(0, 245, 212, 0.24)';
    ctx.lineWidth = Math.max(1, 1.4 * s);
    ctx.stroke();
  }

  try {
    const pngUrl = canvas.toDataURL('image/png');
    if (drewBackground && pngUrl && pngUrl.length > 520_000) {
      // Keep photographic / 3D OG previews well under Signal Desktop's 1 MiB cap for fast mobile previews
      const jpegUrl = canvas.toDataURL('image/jpeg', 0.9);
      if (jpegUrl && jpegUrl.startsWith('data:image/jpeg') && jpegUrl.length < pngUrl.length) {
        return jpegUrl;
      }
    }
    return pngUrl && pngUrl.startsWith('data:image/') ? pngUrl : '';
  } catch {
    return '';
  }
}

/**
 * Backward-compatible alias for `composeBrandedOgPng`.
 */
export const composeCenteredLogoOgPng = composeBrandedOgPng;

/**
 * Silently captures a best-angled 1200x630 WebGL 3D shot for a Land and persists it via
 * `api.updateLandOgSettings` whenever the stored `ogPreviewSig` does not match the live
 * `ogContentSig`.
 *
 * Strictly safe:
 *  - Land owners may refresh stale auto captures (and force-regenerate).
 *  - Signed-in non-owner viewers (`allowBackfill: true`) may perform a race-safe `backfillOnly: true`
 *    upload ONLY when `shot.isComplete` is true (every visible artwork mounted cleanly in WebGL).
 *  - No-ops when signed out without `isLandOwner`, or when `ogImageMode !== 'auto'`
 *    (never touches custom uploads or logo-off privacy settings).
 *  - No-ops in non-WebGL / JSDOM environments so SVG placeholders never overwrite real renders.
 *  - No-ops if `parcel.sculptureCount > 0` while `sculptures` haven't loaded yet.
 *  - Deduplicates per `${parcelId}:${liveSig}` across the entire session so PlotVisitView,
 *    LandOgPreviewCard, and ShareHubModal share a single WebGL render and upload.
 */
export async function syncLandOgPreviewIfStale({
  parcel,
  sculptures = [],
  isLandOwner = false,
  allowBackfill = false,
  unitSystem = 'imperial',
  force = false,
  apiClient = null,
  renderShotFn = null,
  composeFn = null,
  onOgSettingsUpdated = null
} = {}) {
  const parcelId = String(parcel?.parcelId || '').trim();
  let hasAuthToken = false;
  try {
    hasAuthToken = typeof localStorage !== 'undefined' && Boolean(getStoredToken());
  } catch {
    hasAuthToken = false;
  }
  const canBackfill = Boolean(!isLandOwner && allowBackfill && (apiClient || hasAuthToken));
  if ((!isLandOwner && !canBackfill) || !parcelId) return null;
  const allowForce = Boolean(force && isLandOwner);
  const mode = normalizeLandOgImageMode(
    parcel?.ogImageMode ?? parcel?.settings?.ogImageMode ?? 'auto'
  );
  if (mode !== 'auto') return null;

  if (!isLandSculptureListReadyForOg(parcel, sculptures)) return null;
  const visible = Array.isArray(sculptures) ? sculptures.filter((s) => s && !s.hidden) : [];
  const liveSig = computeLandOgContentSig({ parcel, sculptures: visible });
  const storedUrl = String(
    parcel?.ogPreviewImageUrl ?? parcel?.settings?.ogPreviewImageUrl ?? ''
  ).trim();
  const storedSig = String(
    parcel?.ogPreviewSig ?? parcel?.settings?.ogPreviewSig ?? ''
  ).trim();

  if (!allowForce && storedUrl && storedSig && storedSig === liveSig) {
    return null;
  }

  const syncKey = `${parcelId.toUpperCase()}:${liveSig}`;
  if (!allowForce && cachedLandOgCompositions.has(syncKey)) {
    return cachedLandOgCompositions.get(syncKey);
  }
  if (!allowForce && syncedLandOgKeys.has(syncKey)) return null;
  if (!allowForce && inflightLandOgSyncs.has(syncKey)) return inflightLandOgSyncs.get(syncKey);

  const effectiveApi = apiClient || api;
  const effectiveRenderShot = renderShotFn || renderLandOgWebglShot;
  const effectiveCompose = composeFn || composeBrandedOgPng;

  const task = (async () => {
    try {
      const shot = await effectiveRenderShot(parcel, visible, {
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height,
        force: allowForce
      });
      if (!shot?.isRealWebgl || !shot.dataUrl) return null;
      // Never poison R2 with fallback beacons when actual 3D artworks failed to load
      if (shot.expectedArtworkCount > 0 && shot.mountedArtworkCount === 0) return null;
      // Non-owner backfill locks in the signature for other visitors, so require every artwork to load
      if (canBackfill && shot.expectedArtworkCount > 0 && !shot.isComplete) return null;

      const composed = await effectiveCompose({
        backgroundDataUrl: shot.dataUrl,
        mode: 'auto',
        parcel,
        sculptures: visible,
        unitSystem,
        width: RECOMMENDED_OG_DIMENSIONS.width,
        height: RECOMMENDED_OG_DIMENSIONS.height
      });
      if (!composed) return null;

      const res = await effectiveApi.updateLandOgSettings(parcelId, {
        autoPreviewDataUrl: composed,
        contentSig: liveSig,
        ...(canBackfill ? { backfillOnly: true } : {}),
        ...(allowForce ? { ogImageMode: 'auto' } : {})
      });
      const result = {
        composed,
        settings: res?.settings || null,
        liveSig,
        shot,
        backfilled: Boolean(res?.backfilled)
      };
      if (res?.settings) {
        if (shot.isComplete || !shot.expectedArtworkCount) {
          recordSyncedLandOgComposition(parcelId, liveSig, result);
        }
        onOgSettingsUpdated?.(res.settings, composed);
      }
      return result;
    } catch (err) {
      const status = err?.status ?? err?.statusCode;
      if (canBackfill && (status === 403 || status === 409)) {
        // Another viewer already synced this liveSig or owner switched away from auto mode
        syncedLandOgKeys.add(syncKey);
      }
      return null;
    } finally {
      inflightLandOgSyncs.delete(syncKey);
    }
  })();

  inflightLandOgSyncs.set(syncKey, task);
  return task;
}

/**
 * Reads a user-selected File/Blob as a data URL for custom OG image upload.
 */
export function readImageFileAsDataUrl(file) {
  return new Promise((resolve, reject) => {
    if (!file) {
      reject(new Error('No image file selected.'));
      return;
    }
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result || ''));
    reader.onerror = () => reject(new Error('Could not read the selected image file.'));
    reader.readAsDataURL(file);
  });
}

/**
 * Builds the live freshness-versioned server OG image URL for a Land.
 */
export function buildLandOgImageUrl(parcel, sculptures = [], apiBase = API_BASE) {
  const pid = String(parcel?.parcelId || '').trim().toUpperCase();
  if (!pid) return '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const sig =
    parcel?.ogContentSig ||
    computeLandOgContentSig({ parcel, sculptures });
  const stamp = String(
    parcel?.ogPreviewUpdatedAt || parcel?.settings?.ogPreviewUpdatedAt || ''
  )
    .replace(/[^0-9]/g, '')
    .slice(-10);
  const version = stamp ? `${sig}-${stamp}` : sig;
  return `${base}/api/og/land/${encodeURIComponent(pid)}.png?v=${encodeURIComponent(version)}`;
}

/**
 * Builds the live freshness-versioned server OG image URL for a 3D Sculpture.
 */
export function buildSculptureOgImageUrl(sculpture, parcel = null, apiBase = API_BASE) {
  const id = String(sculpture?.id || '').trim();
  if (!id) return '';
  const fallbackOrigin =
    typeof window !== 'undefined' && window.location?.origin
      ? window.location.origin
      : 'https://spray.land';
  const base = String(apiBase || fallbackOrigin).replace(/\/+$/, '');
  const sig = computeSculptureOgContentSig({ sculpture, parcel });
  return `${base}/api/og/sculpture/${encodeURIComponent(id)}.png?v=${encodeURIComponent(sig)}`;
}
