import React from 'react';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import TriggerForm from './TriggerForm.jsx';
import {
  formatActionLabel,
  formatUrlHostPreview,
  resolveTriggerActionUrl,
  TRIGGER_LABELS
} from './primitivesConstants.js';

export default function TriggerItemCard({
  trigger,
  links = [],
  boundHiddenLinks = [],
  canManage = false,
  isProposalRole = false,
  isEditing = false,
  isConfirmingDelete = false,
  busyKey = '',
  onFire,
  onStartEdit,
  onCancelEdit,
  onSaveEdit,
  onRequestDelete,
  onCancelDelete,
  onConfirmDelete,
  onAttachHiddenLink
}) {
  const anyBusy = busyKey !== '';
  const isFiring = busyKey === `fire:${trigger.id}`;
  const isSavingEdit = busyKey === `edit_trg:${trigger.id}`;
  const isDeleting = busyKey === `del_trg:${trigger.id}`;

  const boundCount = boundHiddenLinks.length;
  const actionUrl =
    trigger.actionType === 'open_link' ? resolveTriggerActionUrl(trigger, links) : '';
  const hostPreview = actionUrl ? formatUrlHostPreview(actionUrl) : '';
  const actionLabel = formatActionLabel(trigger.actionType);
  const fireCount = Number(trigger.fireCount || 0);
  const cooldownSec = Number(trigger.cooldownSec || 0);

  if (isEditing) {
    return (
      <div
        className="prim-item-card is-editing"
        data-testid={`prim-trigger-row-${trigger.id}`}
      >
        <TriggerForm
          mode="edit"
          initialTrigger={trigger}
          links={links}
          boundHiddenLinkCount={boundCount}
          isProposalRole={isProposalRole}
          busy={isSavingEdit}
          disabled={anyBusy && !isSavingEdit}
          onSubmit={(draft) => onSaveEdit?.(trigger, draft)}
          onCancel={onCancelEdit}
          onAttachHiddenLink={onAttachHiddenLink}
        />
      </div>
    );
  }

  return (
    <div
      className={`prim-item-card ${isConfirmingDelete ? 'is-confirming-delete' : ''}`.trim()}
      data-testid={`prim-trigger-row-${trigger.id}`}
    >
      <div className="prim-item-row">
        <div className="prim-item-info">
          <div className="prim-item-title">
            <span className="prim-item-name">{trigger.name}</span>
            <span className="prim-chip">
              {TRIGGER_LABELS[trigger.triggerType] || trigger.triggerType}
            </span>
            {trigger.isHidden && <span className="prim-chip is-hidden">🕵️ Hidden</span>}
            {cooldownSec > 0 && <span className="prim-chip">⏱ {cooldownSec}s</span>}
            {trigger.actionType === 'reveal_hidden' && boundCount > 0 && (
              <span className="prim-chip is-on">
                🔗 {boundCount} link{boundCount === 1 ? '' : 's'}
              </span>
            )}
          </div>

          {trigger.description && <div className="prim-item-desc">{trigger.description}</div>}

          <div className="prim-item-meta">
            <span>{actionLabel}</span>
            <span aria-hidden="true">·</span>
            <span className="mono">Fired {fireCount}×</span>
            {trigger.triggerType === 'proximity_enter' && (
              <>
                <span aria-hidden="true">·</span>
                <span className="mono">{Number(trigger.proximityRadiusM || 4)}m</span>
              </>
            )}
            {trigger.chatCommand && (
              <>
                <span aria-hidden="true">·</span>
                <span className="mono">{trigger.chatCommand}</span>
              </>
            )}
            {hostPreview && actionUrl && (
              <>
                <span aria-hidden="true">·</span>
                <a
                  className="prim-inline-link"
                  href={actionUrl}
                  target="_blank"
                  rel="noopener noreferrer"
                  title={actionUrl}
                >
                  ↗ {hostPreview}
                </a>
              </>
            )}
          </div>

          {trigger.actionType === 'reveal_hidden' && boundCount === 0 && canManage && (
            <div className="prim-inline-nudge">
              <span>No hidden link bound yet</span>
              <button
                type="button"
                className="prim-text-action"
                data-testid={`prim-bind-link-trigger-${trigger.id}`}
                disabled={anyBusy}
                onClick={() => onAttachHiddenLink?.(trigger)}
              >
                + Attach hidden link
              </button>
              <span aria-hidden="true">or</span>
              <button
                type="button"
                className="prim-text-action"
                disabled={anyBusy}
                onClick={() => onStartEdit?.(trigger)}
              >
                change action
              </button>
            </div>
          )}
        </div>

        <div className="prim-item-actions">
          <button
            type="button"
            className={`btn btn-xs btn-primary${isFiring ? ' is-spray-pending' : ''}`}
            data-testid={`prim-fire-trigger-${trigger.id}`}
            disabled={anyBusy}
            onClick={() => onFire?.(trigger)}
          >
            {isFiring ? <SprayCanPendingLoader size={13} /> : '⚡ Fire'}
          </button>
          {canManage && (
            <>
              <button
                type="button"
                className="btn btn-xs btn-outline prim-icon-btn"
                data-testid={`prim-edit-trigger-${trigger.id}`}
                disabled={anyBusy}
                aria-label={`${isProposalRole ? 'Propose edit for' : 'Edit'} trigger ${trigger.name}`}
                title={isProposalRole ? 'Propose trigger edit' : 'Edit trigger'}
                onClick={() => onStartEdit?.(trigger)}
              >
                ✏️
              </button>
              <button
                type="button"
                className="btn btn-xs btn-danger-ghost prim-icon-btn"
                data-testid={`prim-delete-trigger-${trigger.id}`}
                disabled={anyBusy}
                aria-label={`${isProposalRole ? 'Propose removal of' : 'Delete'} trigger ${trigger.name}`}
                title={isProposalRole ? 'Propose trigger removal' : 'Delete trigger'}
                onClick={() => onRequestDelete?.(trigger)}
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
          aria-label={`Confirm delete trigger ${trigger.name}`}
          data-testid={`prim-delete-confirm-${trigger.id}`}
        >
          <span className="prim-confirm-text">
            {isProposalRole ? (
              <>
                Propose removing <strong>&ldquo;{trigger.name}&rdquo;</strong>?
              </>
            ) : (
              <>
                Delete <strong>&ldquo;{trigger.name}&rdquo;</strong>?
              </>
            )}
            {boundCount > 0 && (
              <span className="prim-confirm-warn">
                {' '}
                {boundCount} hidden link{boundCount === 1 ? '' : 's'} will be unbound.
              </span>
            )}
          </span>
          <div className="prim-confirm-actions">
            <button
              type="button"
              className="btn btn-xs btn-outline"
              data-testid={`prim-cancel-delete-trigger-${trigger.id}`}
              disabled={isDeleting}
              onClick={onCancelDelete}
            >
              Cancel
            </button>
            <button
              type="button"
              className={`btn btn-xs btn-danger${isDeleting ? ' is-spray-pending' : ''}`}
              data-testid={`prim-confirm-delete-trigger-${trigger.id}`}
              disabled={anyBusy}
              onClick={() => onConfirmDelete?.(trigger)}
            >
              {isDeleting ? (
                <SprayCanPendingLoader size={12} label="Removing…" />
              ) : isProposalRole ? (
                'Submit Removal'
              ) : (
                'Delete'
              )}
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
