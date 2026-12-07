import React from 'react';
import { triggerHaptic } from '../utils/haptics.js';
import { useSafeBackdropClose } from '../utils/modalBackdropGuard.js';
import InfoTip from './InfoTip.jsx';
import XeroIcon from './XeroIcon.jsx';

const POLICY_COPY = {
  creator_url: {
    label: 'Creator External URL',
    cta: 'Open Full-Res Source ↗',
    hint: 'Platform displays a lightweight ≤512px preview; full-resolution viewing opens the creator’s HTTPS URL.'
  },
  linked_app: {
    label: 'Linked App Viewer',
    cta: 'Open in Linked App ↗',
    hint: 'Higher-resolution playback or interactive media opens in the creator’s linked application.'
  },
  on_land_unlock: {
    label: 'On-Land Full-Res Unlock',
    cta: 'Unlock Full-Res On-Land ↗',
    hint: 'Full-resolution viewing unlocks once your GPS confirms you are physically standing on this Land.'
  }
};

/**
 * Inline low-res Media / Old-Medium Link preview modal with creator-defined full-res button
 * (PRD Sec 3.2 & User Decision A4).
 */
export default function MediaLinkPreviewModal({
  open = false,
  link = null,
  onLandPresent = false,
  onClose = null
}) {
  const backdropProps = useSafeBackdropClose(onClose);

  if (!open || !link) return null;

  const policyKey = link.media?.fullResPolicy || 'creator_url';
  const policyInfo = POLICY_COPY[policyKey] || POLICY_COPY.creator_url;
  const fullResHref = link.media?.fullResUrl || link.targetUrl || '';
  const isLockedRemote = policyKey === 'on_land_unlock' && !onLandPresent;

  return (
    <div
      className="modal-backdrop prim-modal-backdrop"
      data-testid="media-link-preview-backdrop"
      {...backdropProps}
    >
      <div
        className="modal-sheet prim-modal-sheet"
        role="dialog"
        aria-modal="true"
        aria-label={`Media Link Preview: ${link.title}`}
        data-testid="media-link-preview-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="gov-header">
          <div className="gov-header-title">
            <XeroIcon emoji="🖼️" size={18} />
            <h2>{link.title}</h2>
            <InfoTip title="Media & Old-Medium Links" mode="popover" align="left">
              Media Links cache a fast low-resolution preview (≤512px / 150 KB) directly on the
              Land surface while leaving higher-resolution hosting to the creator, linked app, or
              an on-land unlock gate.
            </InfoTip>
          </div>
          <button
            type="button"
            className="btn btn-sm gov-close-btn is-red-close-btn"
            aria-label="Close Media Preview"
            data-testid="media-link-preview-close"
            onClick={() => {
              triggerHaptic('tap');
              onClose?.();
            }}
          >
            <XeroIcon emoji="❌" size={14} />
          </button>
        </div>

        <div className="gov-body">
          {link.media?.previewUrl ? (
            <div className="media-preview-stage">
              <img
                src={link.media.previewUrl}
                alt={link.title}
                className="media-preview-img"
                data-testid="media-link-preview-img"
              />
            </div>
          ) : (
            <div className="gov-empty-card">No cached preview thumbnail attached to this Link.</div>
          )}

          {link.description && <p className="prim-item-desc">{link.description}</p>}

          <div className="prim-meta-pills">
            <span className="prim-chip">{link.linkType === 'old_medium' ? '🎞️ Old Medium' : '🖼️ Media'}</span>
            {link.surfaceAttachment?.face && (
              <span className="prim-chip">◻ Surface: {link.surfaceAttachment.face}</span>
            )}
            <span className="prim-chip">{policyInfo.label}</span>
            {link.media?.width > 0 && link.media?.height > 0 && (
              <span className="prim-chip mono">
                Preview {link.media.width}×{link.media.height}
              </span>
            )}
          </div>

          <p className="prim-muted">{policyInfo.hint}</p>

          <div className="media-preview-actions">
            {isLockedRemote ? (
              <div
                className="status-banner status-banner-warn"
                data-testid="media-link-onland-locked"
              >
                📍 Move physically onto Land <span className="mono">{link.parcelId}</span> to
                unlock full-resolution viewing.
              </div>
            ) : fullResHref ? (
              <a
                className="btn btn-primary"
                href={fullResHref}
                target="_blank"
                rel="noopener noreferrer"
                data-testid="media-link-fullres-btn"
                onClick={() => triggerHaptic('tap')}
              >
                {policyInfo.cta}
              </a>
            ) : (
              <div className="prim-muted">Creator did not attach an external full-res URL.</div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
