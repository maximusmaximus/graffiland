import React, { useEffect, useRef } from 'react';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Shared confirmation warning modal required before permanently deleting an owned artwork
 * from a Desktop artwork label (3D Viewer callout, 3D Map label, or Plot Visit label)
 * or via the Delete / Backspace keyboard shortcut.
 */
export default function DeleteArtworkConfirmModal({
  sculpture = null,
  landName = '',
  busy = false,
  error = '',
  onConfirm,
  onCancel
}) {
  const cancelBtnRef = useRef(null);

  useEffect(() => {
    if (!sculpture) return undefined;
    // Focus Cancel safely on open so repeated Delete/Enter never causes accidental deletion
    cancelBtnRef.current?.focus?.();
    const onKeyDown = (e) => {
      if (e.key === 'Escape' && !busy) {
        e.preventDefault();
        e.stopPropagation();
        onCancel?.();
      }
    };
    window.addEventListener('keydown', onKeyDown, true);
    return () => window.removeEventListener('keydown', onKeyDown, true);
  }, [sculpture, busy, onCancel]);

  if (!sculpture) return null;
  const title = String(sculpture.title || 'this artwork').trim() || 'this artwork';
  const targetLand = String(landName || sculpture.landDisplayName || sculpture.parcelName || 'this Land').trim();

  return (
    <div
      className="modal-backdrop delete-artwork-confirm-backdrop"
      data-testid="delete-sculpture-confirm-backdrop"
      onClick={() => {
        if (!busy) onCancel?.();
      }}
    >
      <div
        className="modal-card delete-artwork-confirm-card"
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="delete-artwork-confirm-title"
        aria-describedby="delete-artwork-confirm-desc"
        data-testid="delete-sculpture-confirm-modal"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="modal-header">
          <h3 id="delete-artwork-confirm-title" className="modal-title" style={{ color: '#ff8da1' }}>
            <XeroIcon emoji="⚠️" size={18} />
            <span>Delete Artwork Permanently?</span>
          </h3>
          <button
            type="button"
            className="btn btn-xs is-red-close-btn"
            aria-label="Cancel delete"
            title="Close"
            disabled={busy}
            onClick={onCancel}
          >
            <XeroIcon emoji="❌" size={12} />
          </button>
        </div>

        <div id="delete-artwork-confirm-desc" className="delete-artwork-confirm-body">
          <p style={{ margin: '0 0 10px', fontSize: 13.5, lineHeight: 1.5 }}>
            Are you sure you want to permanently delete <strong>&ldquo;{title}&rdquo;</strong> from{' '}
            <strong>{targetLand}</strong>?
          </p>
          <div className="delete-artwork-warning-box" role="note">
            <strong>Warning:</strong> This permanently removes the artwork from this Land
            and cannot be undone.
          </div>
          {error && (
            <div className="mono" role="alert" style={{ marginTop: 10, fontSize: 12, color: '#ff708d' }}>
              {error}
            </div>
          )}
        </div>

        <div className="delete-artwork-confirm-actions">
          <button
            ref={cancelBtnRef}
            type="button"
            className="btn"
            data-testid="delete-sculpture-cancel-btn"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className={`btn btn-danger${busy ? ' is-spray-pending' : ''}`}
            data-testid="delete-sculpture-confirm-btn"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? (
              <SprayCanPendingLoader size={15} label="Deleting…" testId="delete-artwork-spray-loader" />
            ) : (
              <>
                <XeroIcon emoji="🗑️" size={14} /> Delete Permanently
              </>
            )}
          </button>
        </div>
      </div>
    </div>
  );
}
