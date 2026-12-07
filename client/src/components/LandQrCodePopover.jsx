import QRCode from 'qrcode';
import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { resolveLandDisplayName } from '../../../shared/landVolume.mjs';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { buildLandDirectionsQrUrl } from '../utils/landDirectionsQr.js';
import { buildGoogleMapsLandUrl, resolveLandCoords } from '../utils/landMapHelpers.js';
import BarcodeIcon from './BarcodeIcon.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Compact Scan-QR popup launched from the barcode icon on any land label.
 * Scanning with a phone camera opens the land in mobile directions mode:
 *  - Within viewing distance (< 300 ft): live on-screen AR arrows guide straight to the land.
 *  - Far away (>= 300 ft): opens the land view with a central lower "Get Directions" Google Maps button.
 */
export default function LandQrCodePopover({ parcel = null, onClose = null }) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [qrError, setQrError] = useState('');
  const [copied, setCopied] = useState(false);

  const parcelId = String(parcel?.parcelId || '').trim();
  const landName = useMemo(
    () => (parcel ? resolveLandDisplayName(parcel, { defaultName: 'Land' }) : 'Land'),
    [parcel]
  );

  const qrUrl = useMemo(() => (parcel ? buildLandDirectionsQrUrl(parcel) : ''), [parcel]);

  const googleMapsUrl = useMemo(() => {
    if (!parcel) return '';
    const coords = resolveLandCoords(parcel);
    return coords ? buildGoogleMapsLandUrl(coords.lat, coords.lng) : '';
  }, [parcel]);

  useEffect(() => {
    if (!qrUrl) {
      setQrDataUrl('');
      setQrError('');
      return undefined;
    }
    let cancelled = false;
    setQrError('');
    QRCode.toString(qrUrl, {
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
        if (!cancelled) {
          setQrDataUrl('');
          setQrError('QR preview unavailable');
        }
      });
    return () => {
      cancelled = true;
    };
  }, [qrUrl]);

  useEffect(() => {
    if (!parcel || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [parcel, onClose]);

  useEffect(() => {
    setCopied(false);
  }, [parcelId]);

  if (!parcel || !parcelId) return null;

  const stopProp = (e) => e.stopPropagation();

  const handleCopyUrl = async (e) => {
    e.stopPropagation();
    if (!qrUrl) return;
    const ok = await copyToClipboard(qrUrl);
    if (ok) {
      setCopied(true);
      setTimeout(() => setCopied(false), 1800);
    }
  };

  const content = (
    <div
      className="land-qr-popover-backdrop"
      data-testid="land-qr-popover-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Scan QR code for mobile directions to ${landName}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
      onPointerDown={stopProp}
      onTouchStart={stopProp}
      onMouseDown={stopProp}
    >
      <div
        className="land-qr-popover-card"
        data-testid="land-qr-popover"
        data-parcel-id={parcelId}
        data-qr-url={qrUrl}
        onClick={stopProp}
      >
        <div className="land-qr-popover-head">
          <div className="land-qr-popover-title-wrap">
            <span className="land-qr-popover-icon" aria-hidden="true">
              <BarcodeIcon size={16} />
            </span>
            <div style={{ minWidth: 0 }}>
              <div className="land-qr-popover-title">{landName}</div>
              <div className="land-qr-popover-sub">Scan on mobile camera</div>
            </div>
          </div>
          <button
            type="button"
            className="land-qr-popover-close is-red-close-btn"
            data-testid="land-qr-popup-close-btn"
            aria-label="Close QR popup"
            title="Close"
            onClick={(e) => {
              e.stopPropagation();
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={12} />
          </button>
        </div>

        <div className="land-qr-popover-code-box">
          {qrDataUrl ? (
            <img
              src={qrDataUrl}
              alt={`QR code for mobile directions to ${landName}`}
              className="land-qr-popover-img"
              data-testid="land-qr-popup-img"
              width={184}
              height={184}
            />
          ) : (
            <div className="land-qr-popover-placeholder mono" data-testid="land-qr-popup-loading">
              {qrError || 'Generating QR…'}
            </div>
          )}
        </div>

        <p className="land-qr-popover-hint">
          Opens live AR arrows when within viewing distance, or the land view with Google Maps
          directions when farther away.
        </p>

        <div className="land-qr-popover-actions">
          <button
            type="button"
            className={`btn btn-xs land-qr-popover-action-btn ${copied ? 'is-copy-confirmed' : ''}`.trim()}
            data-testid="land-qr-popup-copy-btn"
            aria-label="Copy land share link"
            title={copied ? 'Copied!' : 'Copy land share link'}
            onClick={handleCopyUrl}
          >
            {copied ? '✓' : <XeroIcon emoji="🔗" size={14} alt="Copy land share link" />}
          </button>
          {googleMapsUrl && (
            <a
              href={googleMapsUrl}
              target="_blank"
              rel="noopener noreferrer"
              className="btn btn-xs btn-primary land-qr-popover-action-btn"
              data-testid="land-qr-popup-gmaps-link"
              onClick={stopProp}
            >
              <XeroIcon emoji="🧭" size={13} /> Maps
            </a>
          )}
        </div>
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  if (portalRoot) {
    return createPortal(content, portalRoot);
  }
  return content;
}
