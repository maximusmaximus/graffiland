import QRCode from 'qrcode';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import lockupTransparent from '../../../../brand/svg/sprayland-lockup-transparent.svg';
import { copyToClipboard } from '../../utils/clipboard.js';
import { getOverlayPortalRoot } from '../../utils/portalRoot.js';
import {
  buildLandLowAngleSvgDataUrl,
  renderLandIsometricPreview
} from '../../utils/landPreviewRenderer.js';
import { buildPublishedStoryLandPayload } from '../../utils/publishedShareHelpers.js';
import BrandLogo from '../BrandLogo.jsx';
import CopyLinkIcon from '../CopyLinkIcon.jsx';
import InstagramIcon from '../InstagramIcon.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import XeroIcon from '../XeroIcon.jsx';

function loadHtmlImage(src) {
  return new Promise((resolve, reject) => {
    if (!src || typeof Image === 'undefined') {
      reject(new Error('Image unavailable'));
      return;
    }
    const img = new Image();
    img.crossOrigin = 'anonymous';
    img.onload = () => resolve(img);
    img.onerror = (err) => reject(err);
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

function wrapCanvasLines(ctx, text, maxWidth, maxLines = 2) {
  const words = String(text || '').trim().split(/\s+/).filter(Boolean);
  if (words.length === 0) return ['Untitled Art'];
  const lines = [];
  let cur = '';
  for (const word of words) {
    const candidate = cur ? `${cur} ${word}` : word;
    if (ctx.measureText(candidate).width <= maxWidth || !cur) {
      cur = candidate;
    } else {
      lines.push(cur);
      cur = word;
      if (lines.length === maxLines - 1) break;
    }
  }
  if (cur && lines.length < maxLines) lines.push(cur);
  if (lines.length === maxLines) {
    let last = lines[maxLines - 1];
    while (last.length > 3 && ctx.measureText(last).width > maxWidth) {
      last = `${last.slice(0, -2)}…`;
    }
    lines[maxLines - 1] = last;
  }
  return lines;
}

/**
 * Generates a crisp 1080×1920 (9:16) Instagram Story PNG Blob containing:
 *  - The Land with the user's 3D model
 *  - Left-justified SPRAY.LAND lockup logo
 *  - Left-justified Model Name in Open Sans Bold
 *  - Simple scannable QR code linking to the Land (1st model) or Model view (2nd+ model)
 */
async function renderInstagramStoryPngBlob({
  landPreviewUrl,
  qrDataUrl,
  modelTitle,
  landName,
  isLandLink
}) {
  if (typeof document === 'undefined') return null;
  try {
    if (document.fonts?.ready) {
      await document.fonts.ready;
    }
  } catch {
    // non-fatal
  }

  const W = 1080;
  const H = 1920;
  const canvas = document.createElement('canvas');
  canvas.width = W;
  canvas.height = H;
  const ctx = canvas.getContext('2d');
  if (!ctx) return null;

  // Deep atmospheric SPRAY.LAND night gradient
  const bg = ctx.createLinearGradient(0, 0, W, H);
  bg.addColorStop(0, '#060c18');
  bg.addColorStop(0.45, '#0b162d');
  bg.addColorStop(1, '#081224');
  ctx.fillStyle = bg;
  ctx.fillRect(0, 0, W, H);

  // Subtle neon ambient glow
  const glowA = ctx.createRadialGradient(W * 0.5, H * 0.42, 40, W * 0.5, H * 0.42, 540);
  glowA.addColorStop(0, 'rgba(0, 245, 212, 0.22)');
  glowA.addColorStop(1, 'rgba(0, 245, 212, 0)');
  ctx.fillStyle = glowA;
  ctx.fillRect(0, 0, W, H);

  const glowB = ctx.createRadialGradient(W * 0.85, H * 0.14, 10, W * 0.85, H * 0.14, 360);
  glowB.addColorStop(0, 'rgba(255, 62, 127, 0.18)');
  glowB.addColorStop(1, 'rgba(255, 62, 127, 0)');
  ctx.fillStyle = glowB;
  ctx.fillRect(0, 0, W, H);

  const padX = 76;

  // 1) Land + Model hero card (upper/middle centerpiece)
  const heroX = padX;
  const heroY = 128;
  const heroW = W - padX * 2;
  const heroH = 980;

  ctx.save();
  drawRoundedRectPath(ctx, heroX, heroY, heroW, heroH, 42);
  ctx.fillStyle = '#071122';
  ctx.fill();
  ctx.clip();

  if (landPreviewUrl) {
    try {
      const heroImg = await loadHtmlImage(landPreviewUrl);
      const scale = Math.max(heroW / heroImg.width, heroH / heroImg.height);
      const dw = heroImg.width * scale;
      const dh = heroImg.height * scale;
      ctx.drawImage(heroImg, heroX + (heroW - dw) / 2, heroY + (heroH - dh) / 2, dw, dh);
    } catch {
      // keep styled fallback canvas background
    }
  }
  ctx.restore();

  drawRoundedRectPath(ctx, heroX, heroY, heroW, heroH, 42);
  ctx.strokeStyle = 'rgba(0, 245, 212, 0.48)';
  ctx.lineWidth = 4;
  ctx.stroke();

  // 2) Left-justified SPRAY.LAND logo
  const brandY = heroY + heroH + 64;
  let afterLogoY = brandY + 68;
  try {
    const logoImg = await loadHtmlImage(lockupTransparent);
    const logoH = 58;
    const logoW = (logoImg.width / Math.max(1, logoImg.height)) * logoH;
    ctx.drawImage(logoImg, padX, brandY, logoW, logoH);
    afterLogoY = brandY + logoH + 34;
  } catch {
    ctx.font = '700 44px "Open Sans", sans-serif';
    ctx.fillStyle = '#00f5d4';
    ctx.textAlign = 'left';
    ctx.textBaseline = 'top';
    ctx.fillText('SPRAY.LAND', padX, brandY);
    afterLogoY = brandY + 68;
  }

  // 3) Left-justified Model Name in Open Sans Bold
  ctx.textAlign = 'left';
  ctx.textBaseline = 'top';
  ctx.fillStyle = '#ffffff';
  ctx.font = '700 66px "Open Sans", sans-serif';
  const titleLines = wrapCanvasLines(ctx, modelTitle, W - padX * 2, 2);
  let textCursorY = afterLogoY;
  for (const line of titleLines) {
    ctx.fillText(line, padX, textCursorY);
    textCursorY += 78;
  }

  // Land name caption
  if (landName) {
    ctx.fillStyle = 'rgba(186, 230, 253, 0.88)';
    ctx.font = '700 32px "Open Sans", sans-serif';
    ctx.fillText(landName, padX, textCursorY + 8);
    textCursorY += 56;
  }

  // 4) Simple QR code panel at the bottom
  const qrBoxSize = 276;
  const qrX = padX;
  const qrY = Math.max(textCursorY + 34, H - padX - qrBoxSize - 24);
  drawRoundedRectPath(ctx, qrX, qrY, qrBoxSize, qrBoxSize, 28);
  ctx.fillStyle = '#ffffff';
  ctx.fill();

  if (qrDataUrl) {
    try {
      const qrImg = await loadHtmlImage(qrDataUrl);
      ctx.drawImage(qrImg, qrX + 18, qrY + 18, qrBoxSize - 36, qrBoxSize - 36);
    } catch {
      // ignore
    }
  }

  ctx.textAlign = 'left';
  ctx.textBaseline = 'middle';
  ctx.fillStyle = '#00f5d4';
  ctx.font = '700 32px "Open Sans", sans-serif';
  ctx.fillText(
    isLandLink ? 'SCAN TO OPEN LAND' : 'SCAN TO VIEW 3D MODEL',
    qrX + qrBoxSize + 40,
    qrY + qrBoxSize * 0.4
  );
  ctx.fillStyle = 'rgba(226, 232, 240, 0.82)';
  ctx.font = '700 26px "Open Sans", sans-serif';
  ctx.fillText('spray.land', qrX + qrBoxSize + 40, qrY + qrBoxSize * 0.64);

  return new Promise((resolve) => {
    try {
      canvas.toBlob((blob) => resolve(blob || null), 'image/png');
    } catch {
      resolve(null);
    }
  });
}

/**
 * Instagram Story (9:16) share preview modal launched from the Instagram icon button.
 * Displays:
 *  - The Land with the user's 3D model
 *  - Left-justified SPRAY.LAND logo
 *  - Model name directly beneath in Open Sans Bold (left-justified)
 *  - Simple scannable QR code linking to Land (1st model) or Model view (2nd+ model)
 */
export default function InstagramStoryShareModal({
  open = false,
  mintReceipt = null,
  activeTargetLand = null,
  previewSourceVoxels = [],
  placedCatalogItem = null,
  landName = 'Land',
  modelTitle = 'Untitled Art',
  shareUrl = '',
  shareTargetType = 'land',
  onShowHint = null,
  onClose = null
}) {
  const [landPreviewUrl, setLandPreviewUrl] = useState('');
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [exportBusy, setExportBusy] = useState(false);
  const [copied, setCopied] = useState(false);

  const storyPayload = useMemo(
    () =>
      buildPublishedStoryLandPayload({
        mintReceipt,
        activeTargetLand,
        previewSourceVoxels,
        placedCatalogItem
      }),
    [activeTargetLand, mintReceipt, placedCatalogItem, previewSourceVoxels]
  );

  // Instant SVG Land+Model preview upgraded to crisp WebGL 3D isometric render when available
  useEffect(() => {
    if (!open) return undefined;
    let cancelled = false;
    const immediateSvg = buildLandLowAngleSvgDataUrl(storyPayload.land, storyPayload.sculptures);
    setLandPreviewUrl(immediateSvg);

    renderLandIsometricPreview(storyPayload.land, storyPayload.sculptures, {
      width: 720,
      height: 720
    })
      .then((renderedUrl) => {
        if (!cancelled && renderedUrl) {
          setLandPreviewUrl(renderedUrl);
        }
      })
      .catch(() => {
        // Keep immediate SVG preview
      });

    return () => {
      cancelled = true;
    };
  }, [open, storyPayload]);

  // Simple scannable QR code linking to Land (1st model) or Model view (2nd+ model)
  useEffect(() => {
    if (!open || !shareUrl) {
      setQrDataUrl('');
      return undefined;
    }
    let cancelled = false;
    QRCode.toString(shareUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'M',
      color: { dark: '#060c18', light: '#ffffff' }
    })
      .then((svgMarkup) => {
        if (!cancelled) {
          setQrDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`);
        }
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, shareUrl]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, onClose]);

  useEffect(() => {
    setCopied(false);
  }, [open, shareUrl]);

  if (!open || !shareUrl) return null;

  const isLandLink = shareTargetType === 'land';
  const safeSlug =
    String(modelTitle || 'sprayland')
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 40) || 'artwork';

  const triggerDownload = (blob) => {
    if (!blob || typeof URL === 'undefined' || typeof document === 'undefined') return;
    const objUrl = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = objUrl;
    a.download = `sprayland-story-${safeSlug}.png`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    setTimeout(() => URL.revokeObjectURL(objUrl), 4000);
  };

  const handleSaveOrShare = async ({ preferNativeShare = false } = {}) => {
    setExportBusy(true);
    try {
      const blob = await renderInstagramStoryPngBlob({
        landPreviewUrl,
        qrDataUrl,
        modelTitle,
        landName,
        isLandLink
      });
      if (!blob) {
        onShowHint?.('Story image export unavailable on this device.');
        return;
      }
      if (preferNativeShare && typeof navigator !== 'undefined' && typeof navigator.share === 'function') {
        const file = new File([blob], `sprayland-story-${safeSlug}.png`, { type: 'image/png' });
        const canShareFiles =
          typeof navigator.canShare !== 'function' || navigator.canShare({ files: [file] });
        if (canShareFiles) {
          try {
            await navigator.share({
              files: [file],
              title: `${modelTitle} on SPRAY.LAND`,
              text: `Check out "${modelTitle}" on ${landName} — ${shareUrl}`
            });
            onShowHint?.('Opened Story share sheet!');
            return;
          } catch (err) {
            if (err?.name === 'AbortError') return;
          }
        }
      }
      triggerDownload(blob);
      onShowHint?.('Saved 9:16 Instagram Story image!');
    } finally {
      setExportBusy(false);
    }
  };

  const handleCopyLink = async () => {
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
    onShowHint?.(ok ? 'Copied share link!' : 'Copy unavailable');
  };

  const node = (
    <div
      className="publish-share-modal-backdrop"
      data-testid="insta-story-share-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Instagram Story preview for ${modelTitle}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
    >
      <div
        className="insta-story-modal-shell"
        data-testid="insta-story-share-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="insta-story-modal-head">
          <div className="insta-story-modal-title">
            <InstagramIcon size={17} />
            <span>Instagram Story Preview</span>
          </div>
          <button
            type="button"
            className="publish-qr-share-close"
            data-testid="insta-story-close-btn"
            aria-label="Close Instagram Story preview"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={13} />
          </button>
        </div>

        {/* Exact 9:16 Instagram Story card preview */}
        <div
          className="insta-story-preview-card"
          data-testid="insta-story-preview-card"
          data-aspect="9:16"
          data-qr-url={shareUrl}
          data-share-target-type={shareTargetType}
        >
          <div className="insta-story-land-stage" data-testid="insta-story-land-stage">
            {landPreviewUrl ? (
              <img
                src={landPreviewUrl}
                alt={`${landName} with ${modelTitle}`}
                className="insta-story-land-img"
                data-testid="insta-story-land-img"
              />
            ) : (
              <div className="insta-story-land-loading mono">Rendering Land…</div>
            )}
          </div>

          <div className="insta-story-brand-block" data-testid="insta-story-brand-block">
            <div className="insta-story-logo-row" data-testid="insta-story-logo-row">
              <BrandLogo variant="lockup" tone="dark" height={22} />
            </div>
            <div className="insta-story-model-name" data-testid="insta-story-model-name">
              {modelTitle}
            </div>
            <div className="insta-story-land-caption" data-testid="insta-story-land-caption">
              {landName}
            </div>
          </div>

          <div className="insta-story-qr-row" data-testid="insta-story-qr-row">
            <div className="insta-story-qr-box">
              {qrDataUrl ? (
                <img
                  src={qrDataUrl}
                  alt={`QR link to ${isLandLink ? landName : modelTitle}`}
                  className="insta-story-qr-img"
                  data-testid="insta-story-qr-img"
                  width={78}
                  height={78}
                />
              ) : (
                <span className="mono" style={{ fontSize: 10, color: '#060c18' }}>
                  QR
                </span>
              )}
            </div>
            <div className="insta-story-qr-meta">
              <div className="insta-story-qr-cta">
                {isLandLink ? 'Scan to open Land' : 'Scan to view Model'}
              </div>
              <div className="insta-story-qr-domain mono">spray.land</div>
            </div>
          </div>
        </div>

        <div className="insta-story-actions">
          <button
            type="button"
            className={`btn btn-primary${exportBusy ? ' is-spray-pending' : ''}`}
            data-testid="insta-story-share-btn"
            disabled={exportBusy}
            onClick={() => handleSaveOrShare({ preferNativeShare: true })}
          >
            {exportBusy ? (
              <SprayCanPendingLoader size={15} label="Preparing…" />
            ) : (
              <>
                <InstagramIcon size={15} /> Share Story
              </>
            )}
          </button>
          <button
            type="button"
            className="btn"
            data-testid="insta-story-download-btn"
            disabled={exportBusy}
            onClick={() => handleSaveOrShare({ preferNativeShare: false })}
          >
            <XeroIcon emoji="⬇️" size={14} /> Save PNG
          </button>
          <button
            type="button"
            className="btn"
            data-testid="insta-story-copy-link-btn"
            onClick={handleCopyLink}
          >
            {copied ? '✓ Copied' : <CopyLinkIcon size={15} />}
          </button>
        </div>
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  if (portalRoot) {
    return createPortal(node, portalRoot);
  }
  return node;
}
