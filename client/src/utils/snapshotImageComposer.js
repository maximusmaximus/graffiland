import QRCode from 'qrcode';
import { buildParcelShareUrl } from '../../../shared/landVolume.mjs';
import lockupTransparent from '../../../brand/svg/sprayland-lockup-transparent.svg';

/**
 * Resolves the canonical Land destination URL encoded in the bottom-left QR code
 * and shared links so scanning the QR code ALWAYS takes users to the exact Land
 * from where the image was screenshoted.
 */
export function resolveSnapshotLandQrUrl(snapshot) {
  let origin = 'https://spray.land';
  const rawCandidate = String(snapshot?.landUrl || snapshot?.shareUrl || '').trim();
  if (/^https?:\/\//i.test(rawCandidate)) {
    try {
      origin = new URL(rawCandidate).origin;
    } catch {
      origin = 'https://spray.land';
    }
  }
  const parcelId = String(snapshot?.parcelId || '').trim().toUpperCase();
  if (parcelId) {
    return buildParcelShareUrl({
      origin,
      pathname: '/',
      parcelId,
      customName: String(snapshot?.landName || '').trim(),
      compact: true
    });
  }
  return rawCandidate || origin;
}

/**
 * Pure immutable array reorder helper used by drag-to-reorder and step buttons in Manage Mode.
 */
export function reorderArrayMove(list, fromIndex, toIndex) {
  if (!Array.isArray(list)) return [];
  const len = list.length;
  if (fromIndex < 0 || fromIndex >= len || toIndex < 0 || toIndex >= len || fromIndex === toIndex) {
    return list.slice();
  }
  const next = list.slice();
  const [moved] = next.splice(fromIndex, 1);
  next.splice(toIndex, 0, moved);
  return next;
}

/**
 * Generates a scannable SVG data URL for a snapshot's bottom-left QR code.
 */
export async function generateSnapshotQrSvgDataUrl(shareUrl) {
  const cleanUrl = String(shareUrl || '').trim() || 'https://spray.land';
  const svgMarkup = await QRCode.toString(cleanUrl, {
    type: 'svg',
    margin: 1,
    errorCorrectionLevel: 'M',
    color: { dark: '#060c18', light: '#ffffff' }
  });
  return `data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`;
}

function loadHtmlImage(src, timeoutMs = 2500) {
  return new Promise((resolve, reject) => {
    if (!src || typeof Image === 'undefined') {
      reject(new Error('Image unavailable'));
      return;
    }
    let settled = false;
    const img = new Image();
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      reject(new Error('Image load timed out'));
    }, timeoutMs);
    img.crossOrigin = 'anonymous';
    img.onload = () => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(img);
    };
    img.onerror = (err) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      reject(err);
    };
    img.src = src;
  });
}

function drawRoundedRectPath(ctx, x, y, w, h, r) {
  const radius = Math.min(r, w / 2, h / 2);
  ctx.beginPath();
  ctx.moveTo(x + radius, y);
  ctx.arcTo(x + w, y, x + w, y + h, radius);
  ctx.arcTo(x + w, y + h, x, y + h, radius);
  ctx.arcTo(x, y + h, x, y, radius);
  ctx.arcTo(x, y, x + w, y, radius);
  ctx.closePath();
}

export function buildSnapshotFileSlug(snapshot) {
  const raw =
    snapshot?.modelName || snapshot?.landName || snapshot?.parcelId || snapshot?.id || 'snapshot';
  const clean = String(raw)
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40);
  return clean || 'snapshot';
}

export function buildSnapshotShareCaption(snapshot) {
  const land = snapshot?.landName || 'SPRAY.LAND';
  const model = snapshot?.modelName || '';
  const handle = snapshot?.username ? ` by @${String(snapshot.username).replace(/^@+/, '')}` : '';
  if (model) {
    return `"${model}" on ${land}${handle} — captured in AR on SPRAY.LAND`;
  }
  return `${land}${handle} — captured in AR on SPRAY.LAND`;
}

/**
 * Builds direct share URLs so users can share to any site when native Web Share API is unavailable.
 */
export function buildAnySiteShareLinks(snapshot) {
  const url = resolveSnapshotLandQrUrl(snapshot);
  const caption = buildSnapshotShareCaption(snapshot);
  const encodedUrl = encodeURIComponent(url);
  const encodedText = encodeURIComponent(caption);
  const encodedCombined = encodeURIComponent(`${caption} ${url}`);
  return [
    {
      id: 'x',
      label: 'X / Twitter',
      href: `https://twitter.com/intent/tweet?text=${encodedText}&url=${encodedUrl}`
    },
    {
      id: 'whatsapp',
      label: 'WhatsApp',
      href: `https://wa.me/?text=${encodedCombined}`
    },
    {
      id: 'telegram',
      label: 'Telegram',
      href: `https://t.me/share/url?url=${encodedUrl}&text=${encodedText}`
    },
    {
      id: 'reddit',
      label: 'Reddit',
      href: `https://www.reddit.com/submit?url=${encodedUrl}&title=${encodedText}`
    },
    {
      id: 'facebook',
      label: 'Facebook',
      href: `https://www.facebook.com/sharer/sharer.php?u=${encodedUrl}`
    }
  ];
}

/**
 * Composites the full-bleed snapshot photo with the bottom-left small QR code
 * and the official SPRAY.LAND logo directly above it for Download & Share exports.
 */
export async function renderBrandedSnapshotBlob({
  imageUrl,
  shareUrl = 'https://spray.land',
  qrDataUrl = ''
}) {
  if (typeof document === 'undefined' || !imageUrl) return null;

  const probeCanvas = document.createElement('canvas');
  const probeCtx = probeCanvas.getContext?.('2d');
  if (!probeCtx || typeof probeCanvas.toBlob !== 'function') return null;

  let baseImg = null;
  try {
    baseImg = await loadHtmlImage(imageUrl);
  } catch {
    return null;
  }

  const natW = Math.max(360, baseImg.naturalWidth || baseImg.width || 1080);
  const natH = Math.max(360, baseImg.naturalHeight || baseImg.height || 1440);
  const maxEdge = 1600;
  const scale = Math.min(1, maxEdge / Math.max(natW, natH));
  const W = Math.round(natW * scale);
  const H = Math.round(natH * scale);

  const canvas = probeCanvas;
  canvas.width = W;
  canvas.height = H;
  const ctx = probeCtx;

  ctx.drawImage(baseImg, 0, 0, W, H);

  const minSide = Math.min(W, H);
  const pad = Math.max(18, Math.round(minSide * 0.036));
  const qrSize = Math.max(76, Math.min(168, Math.round(minSide * 0.165)));
  const qrFramePad = Math.max(6, Math.round(qrSize * 0.08));
  const qrBoxSize = qrSize + qrFramePad * 2;
  const logoH = Math.max(18, Math.min(34, Math.round(qrBoxSize * 0.22)));
  const logoGap = Math.max(8, Math.round(qrBoxSize * 0.09));

  // Subtle dark scrim under bottom-left logo + QR for legibility over bright camera scenes
  const scrimR = Math.round(qrBoxSize * 2.1);
  const scrim = ctx.createRadialGradient(pad + qrBoxSize * 0.4, H - pad - qrBoxSize * 0.4, 8, pad + qrBoxSize * 0.4, H - pad - qrBoxSize * 0.4, scrimR);
  scrim.addColorStop(0, 'rgba(6, 12, 24, 0.72)');
  scrim.addColorStop(0.65, 'rgba(6, 12, 24, 0.34)');
  scrim.addColorStop(1, 'rgba(6, 12, 24, 0)');
  ctx.fillStyle = scrim;
  ctx.fillRect(0, Math.max(0, H - scrimR * 1.2), Math.min(W, scrimR * 1.4), scrimR * 1.2);

  // Small QR code at bottom-left
  const qrX = pad;
  const qrY = H - pad - qrBoxSize;
  drawRoundedRectPath(ctx, qrX, qrY, qrBoxSize, qrBoxSize, Math.round(qrBoxSize * 0.12));
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  const resolvedQrUrl = qrDataUrl || (await generateSnapshotQrSvgDataUrl(shareUrl).catch(() => ''));
  if (resolvedQrUrl) {
    try {
      const qrImg = await loadHtmlImage(resolvedQrUrl);
      ctx.drawImage(qrImg, qrX + qrFramePad, qrY + qrFramePad, qrSize, qrSize);
    } catch {
      // non-fatal
    }
  }

  // SPRAY.LAND logo directly above the bottom-left QR code
  const logoY = qrY - logoGap - logoH;
  try {
    const logoImg = await loadHtmlImage(lockupTransparent);
    const logoW = Math.min(W * 0.52, (logoImg.width / Math.max(1, logoImg.height)) * logoH);
    ctx.drawImage(logoImg, qrX, logoY, logoW, logoH);
  } catch {
    ctx.font = `700 ${logoH}px "Open Sans", sans-serif`;
    ctx.fillStyle = '#00f5d4';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('SPRAY.LAND', qrX, logoY);
  }

  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob || null), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

export function triggerSnapshotBlobDownload(blob, snapshot) {
  if (!blob || typeof URL === 'undefined' || typeof document === 'undefined') return false;
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = `sprayland-snapshot-${buildSnapshotFileSlug(snapshot)}.png`;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
  return true;
}

/**
 * Shares a branded snapshot PNG to any native app via Web Share API, falling back cleanly
 * when the browser does not support file or URL sharing.
 */
export async function shareSnapshotNative({ blob, snapshot }) {
  if (typeof navigator === 'undefined' || typeof navigator.share !== 'function') {
    return { shared: false, reason: 'unsupported' };
  }
  const url = resolveSnapshotLandQrUrl(snapshot);
  const title = snapshot?.modelName
    ? `${snapshot.modelName} on SPRAY.LAND`
    : `${snapshot?.landName || 'SPRAY.LAND'} Snapshot`;
  const text = buildSnapshotShareCaption(snapshot);

  if (blob && typeof File === 'function') {
    const file = new File([blob], `sprayland-snapshot-${buildSnapshotFileSlug(snapshot)}.png`, {
      type: 'image/png'
    });
    const canShareFiles =
      typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
    if (canShareFiles) {
      try {
        await navigator.share({ files: [file], title, text, url });
        return { shared: true, method: 'native-files' };
      } catch (err) {
        if (err?.name === 'AbortError') return { shared: false, reason: 'abort' };
      }
    }
  }

  try {
    await navigator.share({ title, text, url });
    return { shared: true, method: 'native-url' };
  } catch (err) {
    if (err?.name === 'AbortError') return { shared: false, reason: 'abort' };
    return { shared: false, reason: 'unsupported' };
  }
}
