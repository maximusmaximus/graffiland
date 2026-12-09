import React from 'react';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import LinkForm from './LinkForm.jsx';
import {
  formatUrlHostPreview,
  getSafeHttpsUrl,
  LINK_DIR_LABELS,
  LINK_TYPE_LABELS
} from './primitivesConstants.js';

export default function LinkItemCard({
  link,
  triggers = [],
  boundTrigger = null,
  canManage = false,
  isProposalRole = false,
  isEditing = false,
  isConfirmingDelete = false,
  busyKey = '',
  onPreviewMedia,
  onTeleport,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onError,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete
}) {
  const anyBusy = busyKey !== '';
  const isSavingEdit = busyKey === `edit_lnk:${link.id}`;
  const isDeleting = busyKey === `del:${link.id}`;
  const safeTargetUrl = getSafeHttpsUrl(link.targetUrl);
  const hostPreview = safeTargetUrl ? formatUrlHostPreview(safeTargetUrl) : '';

  if (isEditing) {
    return (
      <div
        className="prim-item-card is-editing"
        data-testid={`prim-link-row-${link.id}`}
      >
        <LinkForm
          mode="edit"
          initialLink={link}
          triggers={triggers}
          isProposalRole={isProposalRole}
          busy={isSavingEdit}
          disabled={anyBusy && !isSavingEdit}
          onSubmit={(draft) => onSaveEdit?.(link, draft)}
          onCancel={onCancelEdit}
          onError={onError}
        />
      </div>
    );
  }

  return (
    <div
      className={`prim-item-card ${isConfirmingDelete ? 'is-confirming-delete' : ''}`.trim()}
      data-testid={`prim-link-row-${link.id}`}
    >
      <div className="prim-item-row">
        {link.media?.previewUrl && (
          <button
            type="button"
            className="prim-link-thumb-btn"
            aria-label={`Preview media ${link.title}`}
            data-testid={`prim-media-preview-trigger-${link.id}`}
            onClick={() => onPreviewMedia?.(link)}
          >
            <img src={link.media.previewUrl} alt={link.title} className="prim-link-thumb" />
          </button>
        )}

        <div className="prim-item-info">
          <div className="prim-item-title">
            <span className="prim-item-name">{link.title}</span>
            <span className="prim-chip">{LINK_TYPE_LABELS[link.linkType] || link.linkType}</span>
            <span className="prim-chip">{LINK_DIR_LABELS[link.direction] || link.direction}</span>
            {link.surfaceAttachment?.face && (
              <span className="prim-chip">◻ {link.surfaceAttachment.face}</span>
            )}
            {link.isHidden && <span className="prim-chip is-hidden">🕵️ Hidden</span>}
          </div>

          {link.description && <div className="prim-item-desc">{link.description}</div>}

          <div className="prim-item-meta">
            {hostPreview && <span>{hostPreview}</span>}
            {link.targetParcelId && (
              <>
                {hostPreview && <span aria-hidden="true">·</span>}
                <span className="mono">Target: {link.targetParcelId}</span>
              </>
            )}
            {boundTrigger && (
              <>
                {(hostPreview || link.targetParcelId) && <span aria-hidden="true">·</span>}
                <span>🔓 Unlocked by &ldquo;{boundTrigger.name}&rdquo;</span>
              </>
            )}
            {link.media?.fullResPolicy &&
              (link.linkType === 'media' || link.linkType === 'old_medium') && (
                <>
                  {(hostPreview || link.targetParcelId || boundTrigger) && (
                    <span aria-hidden="true">·</span>
                  )}
                  <span>Full-res: {link.media.fullResPolicy.replace(/_/g, ' ')}</span>
                </>
              )}
          </div>
        </div>

        <div className="prim-item-actions">
          {(link.linkType === 'media' || link.linkType === 'old_medium') && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid={`prim-media-preview-btn-${link.id}`}
              onClick={() => onPreviewMedia?.(link)}
            >
              Preview
            </button>
          )}
          {link.targetParcelId && typeof onTeleport === 'function' && (
            <button
              type="button"
              className="btn btn-xs btn-primary"
              data-testid={`prim-teleport-link-${link.id}`}
              onClick={() => onTeleport(link)}
            >
              🚀 Go
            </button>
          )}
          {safeTargetUrl && link.linkType !== 'media' && link.linkType !== 'old_medium' && (
            <a
              className="btn btn-xs btn-outline"
              href={safeTargetUrl}
              target="_blank"
              rel="noopener noreferrer"
            >
              Open ↗
            </a>
          )}
          {canManage && (
            <>
              <button
                type="button"
                className="btn btn-xs btn-outline prim-icon-btn"
                data-testid={`prim-edit-link-${link.id}`}
                disabled={anyBusy}
                aria-label={`${isProposalRole ? 'Propose edit for' : 'Edit'} link ${link.title}`}
                title={isProposalRole ? 'Propose link edit' : 'Edit link'}
                onClick={() => onStartEdit?.(link)}
              >
                ✏️
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger-ghost prim-icon-btn"
                data-testid={`prim-delete-link-${link.id}`}
                disabled={anyBusy}
                aria-label={`${isProposalRole ? 'Propose removal of' : 'Remove'} link ${link.title}`}
                title={isProposalRole ? 'Propose link removal' : 'Remove link'}
                onClick={() => onRequestDelete?.(link)}
              >
                🗑️
              </button>
            </>
          )}
        </div>
      </div>

      {isConfirmingDelete && canManage && (
        <div
          className="prim-confirm-bar"
          role="alertdialog"
          aria-label={`Confirm remove link ${link.title}`}
          data-testid={`prim-delete-link-confirm-${link.id}`}
        >
          <span className="prim-confirm-text">
            {isProposalRole ? (
              <>
                Propose removing link <strong>&ldquo;{link.title}&rdquo;</strong>?
              </>
            ) : (
              <>
                Remove link <strong>&ldquo;{link.title}&rdquo;</strong>?
              </>
            )}
          </span>
          <div className="prim-confirm-actions">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              disabled={isDeleting}
              onClick={onCancelDelete}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`btn btn-xs btn-danger${isDeleting ? ' is-spray-pending' : ''}`}
              data-testid={`prim-confirm-delete-link-${link.id}`}
              disabled={anyBusy}
              onClick={() => onConfirmDelete?.(link)}
            >
              {isDeleting ? (
                <SprayCanPendingLoader size={12} label="Removing…" />
              ) : isProposalRole ? (
                'Submit Removal'
              ) : (
                'Remove'
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
