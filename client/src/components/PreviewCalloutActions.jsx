import React from 'react';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Shared inline action buttons rendered on the right edge of floating PREVIEW
 * callout labels across PlotVisitView, MobileIsometricMap, and LandIsometricPreview:
 *   [👀 Open 3D Preview]  [✅ Approve]  [❌ Reject]
 *
 * Keeps `data-testid="plot-preview-label"` textContent untouched because these
 * buttons sit as siblings next to `.plot-iso-callout-main`.
 */
export default function PreviewCalloutActions({
  sculpture,
  title = '3D Artwork',
  requestId = '',
  sizeTier = 'compact',
  onOpenPreview = null,
  onApprove = null,
  onReject = null,
  busyRequestId = '',
  busyAction = '',
  slowRequestId = ''
}) {
  const safeTitle = String(title || sculpture?.title || '3D Artwork').trim() || '3D Artwork';
  const reqId = String(requestId || sculpture?.pendingRequestId || sculpture?.pendingRequest?.id || '').trim();
  const anyBusy = Boolean(busyRequestId);
  const isThisBusy = Boolean(reqId && busyRequestId === reqId);
  const isApprovingThis = isThisBusy && busyAction === 'approve';
  const isRejectingThis = isThisBusy && busyAction === 'reject';
  const isSlowRejectThis = Boolean(isRejectingThis && slowRequestId === reqId);
  const isPreviewLarge = sizeTier === 'preview-lg';
  const isLarge = isPreviewLarge || sizeTier === 'large';
  const iconSize = isPreviewLarge ? 16 : isLarge ? 13 : 11;
  const loaderSize = isPreviewLarge ? 16 : isLarge ? 14 : 12;
  const showQuickActions = Boolean(reqId && (typeof onApprove === 'function' || typeof onReject === 'function'));

  return (
    <>
      <button
        type="button"
        className="plot-iso-callout-open-btn"
        data-testid="plot-preview-open-btn"
        data-sculpture-id={sculpture?.id || ''}
        data-request-id={reqId || undefined}
        aria-label={`Open 3D preview for ${safeTitle}`}
        title={`Open 3D preview & approve "${safeTitle}"`}
        onPointerDown={(e) => e.stopPropagation()}
        onClick={(e) => {
          e.stopPropagation();
          onOpenPreview?.(sculpture);
        }}
      >
        <XeroIcon emoji="👀" size={iconSize} alt="" />
      </button>
      {showQuickActions && typeof onApprove === 'function' && (
        <button
          type="button"
          className={`plot-iso-callout-approve-btn ${isApprovingThis ? 'is-busy' : ''}`.trim()}
          data-testid="plot-preview-label-approve-btn"
          data-sculpture-id={sculpture?.id || ''}
          data-request-id={reqId}
          data-pending-busy={isApprovingThis ? 'approve' : undefined}
          aria-label={isApprovingThis ? `Approving ${safeTitle}` : `Approve ${safeTitle}`}
          title={isApprovingThis ? `Approving "${safeTitle}"…` : `Approve "${safeTitle}"`}
          disabled={anyBusy}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (anyBusy) return;
            onApprove(sculpture);
          }}
        >
          {isApprovingThis ? (
            <SprayCanPendingLoader size={loaderSize} testId="preview-label-pending-loader" />
          ) : (
            <XeroIcon emoji="✅" size={iconSize} alt="" />
          )}
        </button>
      )}
      {showQuickActions && typeof onReject === 'function' && (
        <button
          type="button"
          className={`plot-iso-callout-reject-btn ${isRejectingThis ? 'is-busy' : ''} ${
            isSlowRejectThis ? 'is-slow' : ''
          }`.trim()}
          data-testid="plot-preview-label-reject-btn"
          data-sculpture-id={sculpture?.id || ''}
          data-request-id={reqId}
          data-pending-busy={isRejectingThis ? 'reject' : undefined}
          data-pending-slow={isSlowRejectThis ? '1' : undefined}
          aria-label={isRejectingThis ? `Rejecting ${safeTitle}` : `Reject ${safeTitle}`}
          title={isRejectingThis ? `Rejecting "${safeTitle}"…` : `Reject "${safeTitle}"`}
          disabled={anyBusy}
          onPointerDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            if (anyBusy) return;
            onReject(sculpture);
          }}
        >
          {isSlowRejectThis ? (
            <SprayCanPendingLoader size={loaderSize} testId="preview-label-pending-loader" />
          ) : (
            <XeroIcon emoji="❌" size={iconSize} alt="" />
          )}
        </button>
      )}
    </>
  );
}
