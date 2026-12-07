import QRCode from 'qrcode';
import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../../utils/clipboard.js';
import { getOverlayPortalRoot } from '../../utils/portalRoot.js';
import BarcodeIcon from '../BarcodeIcon.jsx';
import BrandLogo from '../BrandLogo.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Branded QR code share popup launched from the barcode button next to Share to X.
 *  - Displays the Land name prominently
 *  - Uses High error correction (Level H, 30% recovery) so the official SPRAY.LAND
 *    logo sits cleanly centered in the middle while remaining reliably scannable
 *  - Links to the Land when it is the first model, or to the Model view when 2nd+.
 */
export default function PublishQrShareModal({
  open = false,
  landName = 'Land',
  modelTitle = '',
  shareUrl = '',
  shareTargetType = 'land', // 'land' | 'model'
  onShowHint = null,
  onClose = null
}) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrError, setQrError] = useState('');
  const [copied, setCopied] = useState(false);

  useEffect(() => {
    if (!open || !shareUrl) {
      setQrDataUrl('');
      setQrError('');
      return undefined;
    }
    let cancelled = false;
    setQrError('');
    QRCode.toString(shareUrl, {
      type: 'svg',
      margin: 2,
      errorCorrectionLevel: 'H',
      color: { dark: '#060c18', light: '#ffffff' }
    })
      .then((svgMarkup) => {
        if (!cancelled) {
          setQrDataUrl(`data:image/svg+xml;charset=utf-8,${encodeURIComponent(svgMarkup)}`);
        }
      })
      .catch(() => {
        if (!cancelled) {
          setQrDataUrl('');
          setQrError('QR preview unavailable');
        }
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
  }, [shareUrl, open]);

  if (!open || !shareUrl) return null;

  const stopProp = (e) => e.stopPropagation();
  const isLandLink = shareTargetType === 'land';

  const handleCopy = async (e) => {
    e.stopPropagation();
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
      data-testid="publish-qr-share-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Share QR code for ${landName}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
    >
      <div
        className="publish-qr-share-card"
        data-testid="publish-qr-share-modal"
        data-qr-url={shareUrl}
        data-share-target-type={shareTargetType}
        data-error-correction="H"
        onClick={stopProp}
      >
        <div className="publish-qr-share-head">
          <div className="publish-qr-share-title-group">
            <span className="publish-qr-share-icon" aria-hidden="true">
              <BarcodeIcon size={17} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="publish-qr-share-land-name" data-testid="publish-qr-land-name">
                {landName}
              </div>
              <div className="publish-qr-share-sub">
                {isLandLink
                  ? 'Scan to open this Land'
                  : `Scan to view "${modelTitle || '3D Model'}"`}
              </div>
            </div>
          </div>
          <button
            type="button"
            className="publish-qr-share-close"
            data-testid="publish-qr-close-btn"
            aria-label="Close QR share popup"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={13} />
          </button>
        </div>

        <div className="publish-qr-code-frame" data-testid="publish-qr-code-frame">
          {qrDataUrl ? (
            <div className="publish-qr-code-composite">
              <img
                src={qrDataUrl}
                alt={`QR code for ${landName}`}
                className="publish-qr-code-img"
                data-testid="publish-qr-code-img"
                width={228}
                height={228}
              />
              <div
                className="publish-qr-center-logo"
                data-testid="publish-qr-center-logo"
                aria-hidden="true"
              >
                <BrandLogo variant="mark" tone="light" height={38} decorative />
              </div>
            </div>
          ) : (
            <div className="publish-qr-code-loading mono" data-testid="publish-qr-loading">
              {qrError || 'Generating QR…'}
            </div>
          )}
        </div>

        <div className="publish-qr-target-pill mono" data-testid="publish-qr-target-pill">
          {isLandLink ? '🗺️ Links to Land' : '🧊 Links to Model View'}
        </div>

        <div className="publish-qr-share-actions">
          <button
            type="button"
            className={`btn btn-primary ${copied ? 'is-copy-confirmed' : ''}`.trim()}
            data-testid="publish-qr-copy-btn"
            aria-label={isLandLink ? 'Copy land share link' : 'Copy model share link'}
            title={copied ? 'Copied!' : isLandLink ? 'Copy land share link' : 'Copy model share link'}
            onClick={handleCopy}
          >
            {copied ? (
              '✓'
            ) : (
              <XeroIcon
                emoji="🔗"
                size={15}
                alt={isLandLink ? 'Copy land share link' : 'Copy model share link'}
              />
            )}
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
