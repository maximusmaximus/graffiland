import React, { useCallback, useEffect, useMemo, useState } from 'react';
import { DesktopWindowControls, useDesktopWindow } from './DesktopWindowManager.jsx';
import XeroIcon from './XeroIcon.jsx';
import { createPortal } from 'react-dom';
import { api } from '../utils/api.js';
import { copyToClipboard } from '../utils/clipboard.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import { generateSnapshotQrSvgDataUrl } from '../utils/snapshotImageComposer.js';
import { notifySettingsSaved } from '../utils/toastNotice.js';
import InfoTip from './InfoTip.jsx';
import { SnapshotCameraIcon } from './SnapshotActionIcons.jsx';
import SnapshotInfoTipContent from './SnapshotInfoTipContent.jsx';
import SnapshotLightboxModal from './SnapshotLightboxModal.jsx';
import SnapshotScrubBar from './SnapshotScrubBar.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';

/**
 * Dedicated Desktop Camera Snapshot Hub opened from the bottom-left Camera shortcut icon
 * (only visible when the user meets Camera Snapshot eligibility: visited lands & made art on land).
 *
 * Lets Desktop users:
 *  - Browse, hold-to-manage (jiggle reorder & ❌ delete), view full-bleed (with Land QR, Share,
 *    Download & Delete), and inspect NFT minting status for all their saved Camera Snapshots.
 *  - Scan a quick QR code or copy a direct mobile link to launch AR Camera Snapshot Mode directly
 *    on their phone (`?mode=snapshot`).
 */
export default function DesktopCameraSnapshotModal({
  open = false,
  user = null,
  snapshotStatus = null,
  selectedParcelId = '',
  publicUrl = '',
  onStatusUpdate = null,
  onOpenProfile = null,
  onClose = null
}) {
  const desktopWin = useDesktopWindow();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [snapshots, setSnapshots] = useState([]);
  const [localStatus, setLocalStatus] = useState(snapshotStatus);
  const [activeSnapshotId, setActiveSnapshotId] = useState('');
  const [mobileQrDataUrl, setMobileQrDataUrl] = useState('');
  const [copiedMobileLink, setCopiedMobileLink] = useState(false);

  useEffect(() => {
    if (snapshotStatus) setLocalStatus(snapshotStatus);
  }, [snapshotStatus]);

  const effectiveStatus = localStatus || snapshotStatus;
  const isEligible = Boolean(user?.id && effectiveStatus?.eligible);

  const mobileSnapshotUrl = useMemo(() => {
    const fallbackOrigin =
      typeof window !== 'undefined' && window.location?.origin
        ? window.location.origin
        : 'https://spray.land';
    const rawOrigin = String(publicUrl || fallbackOrigin).replace(/\/+$/, '');
    try {
      const u = new URL(`${rawOrigin}/`);
      if (selectedParcelId) {
        u.searchParams.set('parcel', String(selectedParcelId).trim().toUpperCase());
      }
      u.searchParams.set('mode', 'snapshot');
      return u.toString();
    } catch {
      return 'https://spray.land/?mode=snapshot';
    }
  }, [publicUrl, selectedParcelId]);

  const loadSnapshots = useCallback(async () => {
    if (!open || !user?.id || typeof api.listSnapshots !== 'function') return;
    setLoading(true);
    setError('');
    try {
      const res = await api.listSnapshots();
      if (Array.isArray(res?.snapshots)) {
        setSnapshots(res.snapshots);
      }
      if (res?.snapshotStatus) {
        setLocalStatus(res.snapshotStatus);
        onStatusUpdate?.(res.snapshotStatus);
      }
    } catch (err) {
      setError(err?.message || 'Could not load Camera Snapshots.');
    } finally {
      setLoading(false);
    }
  }, [open, user?.id, onStatusUpdate]);

  useEffect(() => {
    if (!open || !isEligible) {
      setActiveSnapshotId('');
      setCopiedMobileLink(false);
      return undefined;
    }
    loadSnapshots();
    let cancelled = false;
    generateSnapshotQrSvgDataUrl(mobileSnapshotUrl)
      .then((url) => {
        if (!cancelled) setMobileQrDataUrl(url);
      })
      .catch(() => {
        if (!cancelled) setMobileQrDataUrl('');
      });
    return () => {
      cancelled = true;
    };
  }, [open, isEligible, loadSnapshots, mobileSnapshotUrl]);

  const activeSnapshot = useMemo(
    () => (activeSnapshotId ? snapshots.find((s) => s?.id === activeSnapshotId) || null : null),
    [activeSnapshotId, snapshots]
  );

  useEffect(() => {
    if (!open || desktopWin?.isMinimized || typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      if (activeSnapshotId) return;
      if (
        typeof document !== 'undefined' &&
        document.querySelector('.desktop-snapshot-modal-card .info-tip-popover')
      ) {
        return;
      }
      e.preventDefault();
      e.stopPropagation();
      onClose?.();
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [open, desktopWin?.isMinimized, activeSnapshotId, onClose]);

  const handleReorderSnapshots = useCallback(
    async (orderedIds, optimisticList) => {
      if (!Array.isArray(orderedIds) || orderedIds.length === 0) return;
      if (Array.isArray(optimisticList)) {
        setSnapshots(optimisticList);
      }
      try {
        const res = await api.reorderSnapshots(orderedIds);
        if (Array.isArray(res?.snapshots)) setSnapshots(res.snapshots);
        if (res?.snapshotStatus) {
          setLocalStatus(res.snapshotStatus);
          onStatusUpdate?.(res.snapshotStatus);
        }
      } catch (err) {
        notifySettingsSaved(err?.message || 'Could not save snapshot order.', { tone: 'error' });
        loadSnapshots();
      }
    },
    [loadSnapshots, onStatusUpdate]
  );

  const handleDeleteSnapshot = useCallback(
    async (snapOrId) => {
      const snapId = typeof snapOrId === 'string' ? snapOrId : snapOrId?.id;
      if (!snapId) return;
      try {
        const res = await api.deleteSnapshot(snapId);
        setSnapshots((prev) => prev.filter((item) => item.id !== snapId));
        if (activeSnapshotId === snapId) setActiveSnapshotId('');
        if (res?.snapshotStatus) {
          setLocalStatus(res.snapshotStatus);
          onStatusUpdate?.(res.snapshotStatus);
        }
        notifySettingsSaved('Snapshot deleted.');
      } catch (err) {
        notifySettingsSaved(err?.message || 'Could not delete snapshot.', { tone: 'error' });
      }
    },
    [activeSnapshotId, onStatusUpdate]
  );

  const handleCopyMobileLink = async () => {
    const ok = await copyToClipboard(mobileSnapshotUrl);
    if (ok) {
      setCopiedMobileLink(true);
      setTimeout(() => setCopiedMobileLink(false), 1800);
    }
    notifySettingsSaved(
      ok ? 'Copied Mobile Camera Snapshot link!' : 'Could not copy link.',
      ok ? undefined : { tone: 'error' }
    );
  };

  if (!open || !isEligible) return null;

  const pendingCount = Number(effectiveStatus?.pendingSnapshotCount || 0);

  const modalNode = (
    <>
      <div
        className={`modal-backdrop desktop-snapshot-modal-backdrop ${
          desktopWin?.isMinimized ? 'is-desktop-win-minimized' : ''
        } ${desktopWin?.isExpanded ? 'is-desktop-win-expanded' : ''}`.trim()}
        data-testid="desktop-camera-snapshot-backdrop"
        data-window-minimized={desktopWin?.isMinimized ? 'true' : 'false'}
        data-window-expanded={desktopWin?.isExpanded ? 'true' : 'false'}
        role="dialog"
        aria-modal="true"
        aria-label="Camera Snapshot Mode"
        onClick={(e) => {
          if (e.target === e.currentTarget) onClose?.();
        }}
      >
        <div
          className={`modal-card desktop-snapshot-modal-card ${
            desktopWin?.isExpanded ? 'is-desktop-win-expanded' : ''
          }`.trim()}
          data-testid="desktop-camera-snapshot-modal"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="desktop-snapshot-modal-head">
            <div className="desktop-snapshot-modal-title-group">
              <DesktopWindowControls compact viewLabel="Camera Snapshot Mode" />
              <span className="desktop-snapshot-modal-icon-badge" aria-hidden="true">
                <SnapshotCameraIcon size={18} />
              </span>
              <h2 className="desktop-snapshot-modal-title">Camera Snapshot Mode</h2>
              <InfoTip title="How Camera Snapshots & Minting Work" mode="popover" align="left">
                <SnapshotInfoTipContent snapshotStatus={effectiveStatus} />
              </InfoTip>
            </div>
            <button
              type="button"
              className="btn btn-ghost desktop-snapshot-modal-close is-red-close-btn"
              data-testid="desktop-camera-snapshot-close-btn"
              aria-label="Close Camera Snapshot Mode"
              onClick={() => onClose?.()}
            >
              <XeroIcon emoji="❌" size={14} />
            </button>
          </div>

          <div className="desktop-snapshot-modal-body">
            {pendingCount > 0 && (
              <div
                className="desktop-snapshot-pending-banner"
                data-testid="desktop-snapshot-pending-banner"
                role="status"
              >
                <span>
                  You have {pendingCount} captured snapshot{pendingCount === 1 ? '' : 's'} waiting for
                  public-ledger opt-in terms.
                </span>
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  onClick={() => {
                    onClose?.();
                    if (typeof window !== 'undefined') {
                      window.dispatchEvent(
                        new CustomEvent('sprayland:open-notifications', { detail: { tab: 'inbox' } })
                      );
                    }
                  }}
                >
                  🔔 Sign Terms in Notifications
                </button>
              </div>
            )}

            {error && (
              <div className="desktop-snapshot-error" role="alert">
                ⚠️ {error}
              </div>
            )}

            {loading && snapshots.length === 0 ? (
              <div className="desktop-snapshot-loading mono">
                <SprayCanPendingLoader
                  size={22}
                  label="Loading your Camera Snapshots…"
                  testId="desktop-snapshots-spray-loader"
                />
              </div>
            ) : (
              <SnapshotScrubBar
                snapshots={snapshots}
                snapshotStatus={effectiveStatus}
                isOwner={true}
                onSelectSnapshot={(snap) => snap?.id && setActiveSnapshotId(snap.id)}
                onReorderSnapshots={handleReorderSnapshots}
                onDeleteSnapshot={handleDeleteSnapshot}
              />
            )}

            <div className="desktop-snapshot-phone-card" data-testid="desktop-snapshot-phone-handoff">
              <div className="desktop-snapshot-phone-qr-wrap">
                {mobileQrDataUrl ? (
                  <img
                    src={mobileQrDataUrl}
                    alt="QR code to open Camera Snapshot Mode on your phone"
                    className="desktop-snapshot-phone-qr"
                    data-testid="desktop-snapshot-mobile-qr"
                    width={92}
                    height={92}
                  />
                ) : (
                  <span className="mono" style={{ fontSize: 11, color: '#060c18' }}>
                    QR
                  </span>
                )}
              </div>
              <div className="desktop-snapshot-phone-copy">
                <strong>Take AR Camera Snapshots on Your Phone</strong>
                <p>
                  Scan with your phone camera to launch Camera Snapshot Mode directly. Hold your
                  phone still for 2 seconds facing any Land or 3D Model to auto-capture a clean
                  label-free NFT snapshot (up to {effectiveStatus?.maxAutoMints || 10} auto-mints).
                </p>
                <div className="desktop-snapshot-phone-actions">
                  <button
                    type="button"
                    className="btn btn-xs btn-primary"
                    data-testid="desktop-snapshot-copy-mobile-link-btn"
                    onClick={handleCopyMobileLink}
                  >
                    {copiedMobileLink ? '✓ Copied Mobile Link' : '🔗 Copy Mobile Snapshot Link'}
                  </button>
                  {typeof onOpenProfile === 'function' && (
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="desktop-snapshot-open-profile-btn"
                      onClick={() => {
                        onClose?.();
                        onOpenProfile();
                      }}
                    >
                      👤 Open Profile
                    </button>
                  )}
                </div>
              </div>
            </div>
          </div>
        </div>
      </div>

      <SnapshotLightboxModal
        open={Boolean(activeSnapshot)}
        snapshot={activeSnapshot}
        snapshots={snapshots}
        snapshotStatus={effectiveStatus}
        canDelete={true}
        onSelectSnapshot={(snap) => snap?.id && setActiveSnapshotId(snap.id)}
        onDeleteSnapshot={handleDeleteSnapshot}
        onShowHint={(msg) => notifySettingsSaved(msg)}
        onClose={() => setActiveSnapshotId('')}
      />
    </>
  );

  const portalRoot = getOverlayPortalRoot();
  if (portalRoot) return createPortal(modalNode, portalRoot);
  return modalNode;
}
