import React, { useEffect, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';
import {
  buildParcelShareUrl,
  resolveLandDisplayName
} from '../../../shared/landVolume.mjs';
import {
  buildShareToXUrl,
  copyToClipboard
} from '../utils/clipboard.js';
import {
  formatDimensionTriple,
  formatSculptureDimensionTriple,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import BarcodeIcon from './BarcodeIcon.jsx';
import CopyLinkIcon from './CopyLinkIcon.jsx';
import EthAddressBadge from './EthAddressBadge.jsx';
import LandIsometricPreview from './LandIsometricPreview.jsx';
import PublishCelebrationBurst from './studio/PublishCelebrationBurst.jsx';
import PublishQrShareModal from './studio/PublishQrShareModal.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Celebration receipt view shown when a user mints a Land and places a 3D model via Desktop.
 * Reuses the official `PublishCelebrationBurst` (logo zoom + confetti explosion) and displays
 * the live placed land & object inside `LandIsometricPreview` so the user verifies placement immediately.
 */
export default function DesktopPlacementCelebrationModal({
  receipt = null,
  allParcels = [],
  onViewOnMap,
  onOpenLandDetails,
  onOpenManageLand = null,
  onClose
}) {
  const { unitSystem } = useMeasurementUnits();
  const [showMore, setShowMore] = useState(false);
  const [qrOpen, setQrOpen] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);

  const celebrationKey = receipt
    ? `desktop-drop:${receipt.parcel?.parcelId || ''}:${receipt.sculpture?.id || ''}:${receipt.createdAt || ''}`
    : '';

  useEffect(() => {
    if (!receipt) return undefined;
    setShowMore(false);
    setQrOpen(false);
    setCopiedLink(false);
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && !qrOpen) {
        ev.preventDefault();
        onClose?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [receipt, qrOpen, onClose]);

  const parcel = receipt?.parcel || null;
  const sculpture = receipt?.sculpture || null;
  const landName = useMemo(
    () =>
      resolveLandDisplayName(parcel, {
        defaultName: parcel?.customName || 'Land'
      }),
    [parcel]
  );

  const shareUrl = useMemo(() => {
    if (!parcel?.parcelId) return '';
    const origin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://spray.land';
    const pathname =
      typeof window !== 'undefined' && window.location?.pathname ? window.location.pathname : '/';
    return buildParcelShareUrl({
      origin,
      pathname,
      parcelId: parcel.parcelId,
      customName: parcel.customName || landName,
      compact: true
    });
  }, [parcel, landName]);

  const previewSculptures = useMemo(
    () => (sculpture ? [sculpture] : []),
    [sculpture]
  );

  if (!receipt || !parcel) return null;

  const vol = parcel.volume || parcel;
  const landDimsLabel =
    Number.isFinite(Number(vol?.widthMeters)) && Number.isFinite(Number(vol?.depthMeters))
      ? formatDimensionTriple(
          vol.widthMeters,
          vol.depthMeters,
          vol.heightMeters || 18,
          unitSystem,
          { compact: true }
        )
      : '';
  const scaledDims = receipt.scaledDimensions || null;
  const modelDimsLabel = scaledDims
    ? formatSculptureDimensionTriple(
        scaledDims.widthMeters,
        scaledDims.depthMeters,
        scaledDims.heightMeters,
        unitSystem
      )
    : '';

  const handleCopyShareLink = async () => {
    if (!shareUrl) return;
    const ok = await copyToClipboard(shareUrl);
    if (ok) {
      setCopiedLink(true);
      notifySettingsSaved(`Copied share link for "${landName}"!`);
      window.setTimeout(() => setCopiedLink(false), 1800);
    }
  };

  const modalNode = (
    <div
      className="modal-backdrop desktop-celebration-backdrop"
      data-testid="desktop-drop-celebration-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) {
          onClose?.();
        }
      }}
    >
      <PublishCelebrationBurst triggerKey={celebrationKey} />
      <div
        className="modal card desktop-celebration-card"
        role="dialog"
        aria-modal="true"
        aria-label="Land and 3D model placement celebration"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="desktop-celebration-top">
          <div
            className="badge teal publish-congrats-badge"
            data-testid="publish-congrats-badge"
          >
            <XeroIcon emoji="🎊" size={16} />{' '}
            {receipt.addedToExistingLand
              ? `Congrats! Placed art on "${landName}" & minted artwork!`
              : 'Congrats! Minted artwork & created your Land!'}
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs modal-close-red-x"
            aria-label="Close celebration"
            onClick={onClose}
          >
            ❌
          </button>
        </div>

        {/* Live placed Land + 3D Object Preview */}
        <div
          className="desktop-celebration-preview-stage"
          data-testid="desktop-celebration-preview-stage"
        >
          <LandIsometricPreview
            parcel={parcel}
            sculptures={previewSculptures}
            displayNameOverride={landName}
            allParcels={allParcels}
          />
        </div>

        <div
          className="card publish-receipt-card"
          data-testid="publish-receipt-card"
          style={{ fontSize: 12.5, display: 'flex', flexDirection: 'column', gap: 6 }}
        >
          {sculpture?.title && (
            <div>
              <strong>3D Model:</strong> {sculpture.title}
              {modelDimsLabel ? (
                <span className="mono" style={{ color: 'var(--muted)', marginLeft: 6 }}>
                  ({modelDimsLabel})
                </span>
              ) : null}
            </div>
          )}
          <div className="publish-hosted-land-row">
            <div>
              <strong>Hosted Land:</strong>{' '}
              <span data-testid="publish-hosted-land-name">{landName}</span>
              {landDimsLabel ? (
                <span className="mono" style={{ color: 'var(--muted)', marginLeft: 6 }}>
                  ({landDimsLabel})
                </span>
              ) : null}
            </div>
            <button
              type="button"
              className="publish-receipt-more-btn"
              data-testid="publish-receipt-more-btn"
              aria-expanded={showMore}
              onClick={() => setShowMore((prev) => !prev)}
            >
              <span>{showMore ? 'Less' : 'More'}</span>
              <span aria-hidden="true">{showMore ? '▴' : '▾'}</span>
            </button>
          </div>
          <div style={{ fontSize: 11.5, color: 'var(--muted)' }}>
            ✅ Placed &amp; anchored on your new land. Visit in person on Mobile AR and add art
            within 28 days to clear the timer and permanently own the land.
          </div>

          {showMore && (
            <div className="publish-receipt-more-panel" data-testid="publish-receipt-more-panel">
              <div>
                <strong>Parcel ID:</strong> <span className="mono">{parcel.parcelId}</span>
              </div>
              {receipt.mint?.tokenId !== undefined && receipt.mint?.tokenId !== null && (
                <div>
                  <strong>Sculpture Token ID:</strong>{' '}
                  <span className="mono">#{receipt.mint.tokenId}</span>
                </div>
              )}
              <div>
                <strong>Sculpture NFT:</strong> 100% yours (gas-free ERC-721 · 90% net resale)
              </div>
              <div>
                <strong>Resale Fee:</strong> 5% (ERC-2981)
              </div>
              {receipt.ipfs?.metadataCid && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>IPFS CID:</strong>{' '}
                  <EthAddressBadge
                    address={receipt.ipfs.metadataCid}
                    prefixChars={8}
                    suffixChars={6}
                    onCopied={(ok) =>
                      ok && notifySettingsSaved('Copied IPFS metadata CID!')
                    }
                  />
                </div>
              )}
              {receipt.mint?.txHash && (
                <div style={{ display: 'flex', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
                  <strong>Tx Hash:</strong>{' '}
                  <EthAddressBadge
                    address={receipt.mint.txHash}
                    onCopied={(ok) => ok && notifySettingsSaved('Copied transaction hash!')}
                  />
                </div>
              )}
            </div>
          )}
        </div>

        <div className="publish-receipt-actions-row">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="desktop-celebration-view-map-btn"
            onClick={onViewOnMap || onClose}
          >
            <XeroIcon emoji="🗺️" size={16} /> View Land on Map
          </button>
          {typeof onOpenLandDetails === 'function' && (
            <button
              type="button"
              className="btn btn-outline"
              data-testid="desktop-celebration-open-details-btn"
              onClick={() => onOpenLandDetails(parcel)}
            >
              <XeroIcon emoji="👀" size={15} /> Open Land Details
            </button>
          )}
          <button
            type="button"
            className="btn"
            onClick={handleCopyShareLink}
            title="Copy Land share link"
          >
            <CopyLinkIcon size={15} /> {copiedLink ? 'Copied!' : 'Copy Link'}
          </button>
          <a
            className="btn"
            data-testid="publish-share-x-btn"
            href={buildShareToXUrl({
              title: sculpture?.title || landName,
              landName,
              parcelName: parcel.parcelId,
              sculptureId: sculpture?.id || '',
              isOwnLand: true
            })}
            target="_blank"
            rel="noreferrer"
          >
            𝕏 Share to X
          </a>
          <button
            type="button"
            className="btn publish-share-icon-btn"
            data-testid="publish-share-qr-btn"
            aria-label="Show QR code to share"
            title="Show QR code to share"
            onClick={() => setQrOpen(true)}
          >
            <BarcodeIcon size={17} />
          </button>
          {typeof onOpenManageLand === 'function' && (
            <button
              type="button"
              className="btn"
              style={{ borderColor: 'rgba(255, 209, 102, 0.6)', color: 'var(--accent-gold)' }}
              onClick={() => onOpenManageLand(parcel.parcelId)}
            >
              <XeroIcon emoji="⚙️" size={15} /> Manage Land
            </button>
          )}
        </div>

        <PublishQrShareModal
          open={qrOpen}
          landName={landName}
          modelTitle={sculpture?.title || ''}
          shareUrl={shareUrl}
          shareTargetType="land"
          onClose={() => setQrOpen(false)}
        />
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  return portalRoot ? createPortal(modalNode, portalRoot) : modalNode;
}
