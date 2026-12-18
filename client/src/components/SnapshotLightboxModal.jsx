import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import { copyToClipboard } from '../utils/clipboard.js';
import { resolveApiUrl } from '../utils/api.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import {
  buildAnySiteShareLinks,
  generateSnapshotQrSvgDataUrl,
  renderBrandedSnapshotBlob,
  resolveSnapshotLandQrUrl,
  shareSnapshotNative,
  triggerSnapshotBlobDownload
} from '../utils/snapshotImageComposer.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import BrandLogo from './BrandLogo.jsx';
import InfoTip from './InfoTip.jsx';
import {
  SnapshotDeleteIcon,
  SnapshotDownloadIcon,
  SnapshotShareIcon
} from './SnapshotActionIcons.jsx';
import SnapshotInfoTipContent from './SnapshotInfoTipContent.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Full-bleed Camera Snapshot popup viewer:
 *  - Image fills the entire popup viewport
 *  - Top-left "i" InfoTip explaining how image saving & NFT minting works
 *  - Bottom-left SPRAY.LAND logo directly above a small scannable QR code
 *  - Bottom-right custom SVG icon buttons for Share (any app/site), Download, and Delete
 */
export default function SnapshotLightboxModal({
  open = false,
  snapshot = null,
  snapshots = [],
  snapshotStatus = null,
  canDelete = false,
  onSelectSnapshot = null,
  onDeleteSnapshot = null,
  onVisitLand = null,
  onGoHome = null,
  onShowHint = null,
  onClose = null
}) {
  const [qrDataUrl, setQrDataUrl] = useState('');
  const [busyAction, setBusyAction] = useState('');
  const [shareMenuOpen, setShareMenuOpen] = useState(false);
  const [confirmDeleteOpen, setConfirmDeleteOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const shareUrl = useMemo(() => resolveSnapshotLandQrUrl(snapshot), [snapshot]);
  const shareLinks = useMemo(() => buildAnySiteShareLinks(snapshot), [snapshot]);

  const currentIndex = useMemo(() => {
    if (!snapshot?.id || !Array.isArray(snapshots) || snapshots.length === 0) return -1;
    return snapshots.findIndex((item) => item?.id === snapshot.id);
  }, [snapshot?.id, snapshots]);

  const canStepPrev = currentIndex > 0 && typeof onSelectSnapshot === 'function';
  const canStepNext =
    currentIndex >= 0 &&
    currentIndex < snapshots.length - 1 &&
    typeof onSelectSnapshot === 'function';

  useEffect(() => {
    if (!open || !snapshot?.id) {
      setQrDataUrl('');
      setShareMenuOpen(false);
      setConfirmDeleteOpen(false);
      setCopiedLink(false);
      return undefined;
    }
    let cancelled = false;
    setShareMenuOpen(false);
    setConfirmDeleteOpen(false);
    setCopiedLink(false);
    generateSnapshotQrSvgDataUrl(shareUrl)
      .then((url) => {
        if (!cancelled) setQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, snapshot?.id, shareUrl]);

  useEffect(() => {
    if (!open || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (
          typeof document !== 'undefined' &&
          document.querySelector('.info-tip-popover, .snapshot-lightbox-stage [data-info-tip-mode]')
        ) {
          // Let the open top-left "i" InfoTip popover dismiss first before closing the lightbox
          return;
        }
        e.preventDefault();
        e.stopPropagation();
        if (shareMenuOpen) {
          setShareMenuOpen(false);
          return;
        }
        if (confirmDeleteOpen) {
          setConfirmDeleteOpen(false);
          return;
        }
        onClose?.();
      } else if (e.key === 'ArrowLeft' && canStepPrev) {
        e.preventDefault();
        onSelectSnapshot?.(snapshots[currentIndex - 1]);
      } else if (e.key === 'ArrowRight' && canStepNext) {
        e.preventDefault();
        onSelectSnapshot?.(snapshots[currentIndex + 1]);
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [
    open,
    shareMenuOpen,
    confirmDeleteOpen,
    canStepPrev,
    canStepNext,
    currentIndex,
    snapshots,
    onSelectSnapshot,
    onClose
  ]);

  if (!open || !snapshot) return null;

  const notify = (msg, tone = 'success') => {
    if (onShowHint) onShowHint(msg);
    else notifySettingsSaved(msg, { tone });
  };

  const resolvedImageUrl =
    typeof snapshot.imageUrl === 'string' && snapshot.imageUrl.startsWith('/api/')
      ? resolveApiUrl(snapshot.imageUrl) || snapshot.imageUrl
      : snapshot.imageUrl;

  const composeExportBlob = async () => {
    const composed = await renderBrandedSnapshotBlob({
      imageUrl: resolvedImageUrl,
      shareUrl,
      qrDataUrl
    });
    if (composed) return composed;
    if (typeof fetch === 'function' && snapshot.imageUrl) {
      try {
        const res = await fetch(snapshot.imageUrl);
        if (res.ok) return await res.blob();
      } catch {
        // ignore fallback fetch error
      }
    }
    return null;
  };

  const handleDownload = async (e) => {
    e.stopPropagation();
    if (busyAction) return;
    setBusyAction('download');
    setShareMenuOpen(false);
    setConfirmDeleteOpen(false);
    try {
      const blob = await composeExportBlob();
      if (!blob) {
        notify('Snapshot download is unavailable on this browser.', 'error');
        return;
      }
      triggerSnapshotBlobDownload(blob, snapshot);
      notify('Saved branded SPRAY.LAND snapshot!');
    } finally {
      setBusyAction('');
    }
  };

  const handleShare = async (e) => {
    e.stopPropagation();
    if (busyAction) return;
    setConfirmDeleteOpen(false);
    setBusyAction('share');
    try {
      const blob = await composeExportBlob();
      const res = await shareSnapshotNative({ blob, snapshot });
      if (res.shared) {
        setShareMenuOpen(false);
        notify('Opened share sheet!');
        return;
      }
      if (res.reason === 'abort') return;
      // Browser lacks native Web Share -> open "Share to any site" tray
      setShareMenuOpen((prev) => !prev);
    } finally {
      setBusyAction('');
    }
  };

  const handleCopyShareLink = async (e) => {
    e.stopPropagation();
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopiedLink(true);
      setTimeout(() => setCopiedLink(false), 1800);
    }
    notify(ok ? 'Copied link to clipboard!' : 'Copy unavailable', ok ? 'success' : 'error');
  };

  const handleConfirmDelete = async (e) => {
    e.stopPropagation();
    if (busyAction || !onDeleteSnapshot) return;
    setBusyAction('delete');
    try {
      await onDeleteSnapshot(snapshot);
      setConfirmDeleteOpen(false);
    } finally {
      setBusyAction('');
    }
  };

  const subjectLabel = snapshot.modelName
    ? `${snapshot.modelName} at ${snapshot.landName || 'Land'}`
    : snapshot.landName || 'SPRAY.LAND Snapshot';

  const node = (
    <div
      className="snapshot-lightbox-backdrop"
      data-testid="snapshot-lightbox-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label={`Camera snapshot: ${subjectLabel}`}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
    >
      <div
        className="snapshot-lightbox-stage"
        data-testid="snapshot-lightbox-modal"
        data-snapshot-id={snapshot.id}
        onClick={(e) => {
          e.stopPropagation();
          if (shareMenuOpen) setShareMenuOpen(false);
          if (confirmDeleteOpen) setConfirmDeleteOpen(false);
        }}
      >
        {/* Full-bleed captured camera view image */}
        <img
          src={resolvedImageUrl}
          alt={subjectLabel}
          className="snapshot-lightbox-image"
          data-testid="snapshot-lightbox-image"
          draggable={false}
        />

        {/* Subtle edge readability gradients (pointer-events: none) */}
        <div className="snapshot-lightbox-scrim-top" aria-hidden="true" />
        <div className="snapshot-lightbox-scrim-bottom" aria-hidden="true" />

        {/* Top-Left "i" InfoTip on how image saving & NFT minting works */}
        <div
          className="snapshot-lightbox-top-left"
          data-testid="snapshot-lightbox-info"
          onClick={(e) => e.stopPropagation()}
        >
          <InfoTip
            title="How Snapshot Saving & Minting Works"
            mode="popover"
            align="left"
            className="snapshot-lightbox-infotip"
          >
            <SnapshotInfoTipContent snapshot={snapshot} snapshotStatus={snapshotStatus} />
          </InfoTip>
          {snapshot.nft?.autoMinted && snapshot.nft?.tokenId && (
            <span className="snapshot-lightbox-nft-pill mono" data-testid="snapshot-lightbox-nft-badge">
              SSNAP #{snapshot.nft.tokenId}
            </span>
          )}
        </div>

        {/* Top-Right Close Button */}
        <button
          type="button"
          className="snapshot-lightbox-close-btn is-red-close-btn"
          data-testid="snapshot-lightbox-close-btn"
          aria-label="Close snapshot preview"
          onClick={(e) => {
            e.stopPropagation();
            onClose?.();
          }}
        >
          <XeroIcon emoji="❌" size={14} />
        </button>

        {/* Optional Prev / Next Snapshot Arrows */}
        {canStepPrev && (
          <button
            type="button"
            className="snapshot-lightbox-nav-btn is-prev"
            data-testid="snapshot-lightbox-prev-btn"
            aria-label="Previous snapshot"
            onClick={(e) => {
              e.stopPropagation();
              onSelectSnapshot?.(snapshots[currentIndex - 1]);
            }}
          >
            ‹
          </button>
        )}
        {canStepNext && (
          <button
            type="button"
            className="snapshot-lightbox-nav-btn is-next"
            data-testid="snapshot-lightbox-next-btn"
            aria-label="Next snapshot"
            onClick={(e) => {
              e.stopPropagation();
              onSelectSnapshot?.(snapshots[currentIndex + 1]);
            }}
          >
            ›
          </button>
        )}

        {/* Bottom-Left: SPRAY.LAND Logo directly ABOVE Small QR Code */}
        <div
          className="snapshot-lightbox-brand-qr"
          data-testid="snapshot-lightbox-brand-qr"
          data-qr-url={shareUrl}
          onClick={(e) => e.stopPropagation()}
        >
          {typeof onGoHome === 'function' ? (
            <button
              type="button"
              className="snapshot-lightbox-logo-wrap modal-brand-home-btn"
              data-testid="snapshot-lightbox-logo"
              aria-label="SPRAY.LAND Home"
              title="Return to main recent items map"
              onClick={() => onGoHome()}
            >
              <BrandLogo variant="lockup" tone="dark" height={16} />
            </button>
          ) : (
            <div className="snapshot-lightbox-logo-wrap" data-testid="snapshot-lightbox-logo">
              <BrandLogo variant="lockup" tone="dark" height={16} />
            </div>
          )}
          <div className="snapshot-lightbox-qr-frame" data-testid="snapshot-lightbox-qr-frame">
            {qrDataUrl ? (
              <img
                src={qrDataUrl}
                alt={`QR code linking to ${subjectLabel}`}
                className="snapshot-lightbox-qr-img"
                data-testid="snapshot-lightbox-qr"
                width={64}
                height={64}
              />
            ) : (
              <span className="snapshot-lightbox-qr-fallback mono">QR</span>
            )}
          </div>
        </div>

        {/* Fallback "Share to Any Site" Popover (when native OS share sheet isn't available) */}
        {shareMenuOpen && (
          <div
            className="snapshot-share-tray"
            data-testid="snapshot-share-tray"
            role="menu"
            aria-label="Share snapshot to any site"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="snapshot-share-tray-head">
              <strong>Share snapshot</strong>
              <button
                type="button"
                className="snapshot-share-tray-close is-red-close-btn"
                aria-label="Close share options"
                onClick={() => setShareMenuOpen(false)}
              >
                <XeroIcon emoji="❌" size={14} />
              </button>
            </div>
            <div className="snapshot-share-tray-grid">
              {shareLinks.map((dest) => (
                <a
                  key={dest.id}
                  href={dest.href}
                  target="_blank"
                  rel="noreferrer"
                  className="snapshot-share-dest-btn"
                  data-testid={`snapshot-share-site-${dest.id}`}
                  role="menuitem"
                  onClick={() => setShareMenuOpen(false)}
                >
                  {dest.label}
                </a>
              ))}
              <button
                type="button"
                className={`snapshot-share-dest-btn ${copiedLink ? 'is-copy-confirmed' : ''}`.trim()}
                data-testid="snapshot-share-copy-link-btn"
                role="menuitem"
                aria-label="Copy snapshot share link"
                title={copiedLink ? 'Copied!' : 'Copy snapshot share link'}
                onClick={handleCopyShareLink}
              >
                {copiedLink ? '✓' : <XeroIcon emoji="🔗" size={15} alt="Copy snapshot share link" />}
              </button>
              <button
                type="button"
                className="snapshot-share-dest-btn is-accent"
                data-testid="snapshot-share-save-img-btn"
                role="menuitem"
                onClick={handleDownload}
              >
                Save PNG
              </button>
            </div>
          </div>
        )}

        {/* Inline Confirm Delete Pill */}
        {confirmDeleteOpen && canDelete && (
          <div
            className="snapshot-delete-confirm-tray"
            data-testid="snapshot-delete-confirm-tray"
            role="alertdialog"
            aria-label="Confirm delete snapshot"
            onClick={(e) => e.stopPropagation()}
          >
            <span>Remove from profile?</span>
            <div className="snapshot-delete-confirm-btns">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setConfirmDeleteOpen(false)}
              >
                Cancel
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger"
                data-testid="snapshot-confirm-delete-btn"
                disabled={busyAction === 'delete'}
                onClick={handleConfirmDelete}
              >
                {busyAction === 'delete' ? (
                  <SprayCanPendingLoader size={14} label="Deleting…" testId="snapshot-delete-spray-loader" />
                ) : (
                  <>
                    <XeroIcon emoji="❌" size={11} /> Delete
                  </>
                )}
              </button>
            </div>
          </div>
        )}

        {/* Bottom-Right Floating Icon Controls: Visit Land, Share, Download, Delete */}
        <div
          className="snapshot-lightbox-actions"
          data-testid="snapshot-lightbox-actions"
          onClick={(e) => e.stopPropagation()}
        >
          {typeof onVisitLand === 'function' && snapshot.parcelId && (
            <button
              type="button"
              className="snapshot-lightbox-visit-btn"
              data-testid="snapshot-lightbox-visit-land-btn"
              aria-label={`Visit ${snapshot.landName || 'Land'}`}
              title={`Visit ${snapshot.landName || 'Land'}`}
              onClick={(e) => {
                e.stopPropagation();
                onVisitLand(snapshot);
              }}
            >
              <span aria-hidden="true">📍</span>
              <span>Visit Land</span>
            </button>
          )}

          <button
            type="button"
            className={`snapshot-lightbox-icon-btn ${shareMenuOpen ? 'is-active' : ''}`}
            data-testid="snapshot-lightbox-share-btn"
            aria-label="Share snapshot"
            title="Share to any app or site"
            disabled={busyAction === 'share'}
            onClick={handleShare}
          >
            <SnapshotShareIcon size={20} />
          </button>

          <button
            type="button"
            className="snapshot-lightbox-icon-btn"
            data-testid="snapshot-lightbox-download-btn"
            aria-label="Download snapshot"
            title="Download branded PNG"
            disabled={busyAction === 'download'}
            onClick={handleDownload}
          >
            <SnapshotDownloadIcon size={20} />
          </button>

          {canDelete && onDeleteSnapshot && (
            <button
              type="button"
              className={`snapshot-lightbox-icon-btn is-danger ${
                confirmDeleteOpen ? 'is-active' : ''
              }`}
              data-testid="snapshot-lightbox-delete-btn"
              aria-label="Delete snapshot"
              title="Delete snapshot"
              disabled={busyAction === 'delete'}
              onClick={(e) => {
                e.stopPropagation();
                setShareMenuOpen(false);
                setConfirmDeleteOpen((prev) => !prev);
              }}
            >
              <SnapshotDeleteIcon size={20} />
            </button>
          )}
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
