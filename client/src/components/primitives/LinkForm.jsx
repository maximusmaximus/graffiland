import React, { useEffect, useState } from 'react';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import {
  buildEmptyLinkDraft,
  downscaleMediaPreviewFile,
  FACE_OPTIONS,
  LINK_TYPE_OPTIONS
} from './primitivesConstants.js';

export default function LinkForm({
  triggers = [],
  preset = null,
  isProposalRole = false,
  busy = false,
  disabled = false,
  onSubmit,
  onCancel,
  onError
}) {
  const [draft, setDraft] = useState(() => buildEmptyLinkDraft(preset || {}));

  useEffect(() => {
    setDraft(buildEmptyLinkDraft(preset || {}));
  }, [preset]);

  const updateField = (key, value) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
  };

  const handlePreviewFileChange = async (e) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const scaled = await downscaleMediaPreviewFile(file);
      updateField('preview', scaled);
    } catch (err) {
      onError?.(err?.message || 'Could not process preview image.');
    }
  };

  const handleKeyDown = (e) => {
    if (e.key === 'Escape' && !busy && typeof onCancel === 'function') {
      e.preventDefault();
      e.stopPropagation();
      onCancel();
    }
  };

  const handleSubmit = (e) => {
    e.preventDefault();
    if (!draft.title.trim() || disabled || busy) return;
    onSubmit?.(draft);
  };

  return (
    <form
      className="prim-form"
      data-testid="prim-add-link-form"
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
    >
      <div className="prim-form-title">
        <strong>{isProposalRole ? 'Propose Surface Link' : 'Attach Surface Link'}</strong>
        <span className="prim-role-note">
          {isProposalRole ? 'Routes to Link queue for approval' : 'Attaches immediately'}
        </span>
      </div>

      <div className="prim-form-grid">
        <select
          className="input"
          aria-label="Link type"
          value={draft.linkType}
          onChange={(e) => updateField('linkType', e.target.value)}
        >
          {LINK_TYPE_OPTIONS.map((opt) => (
            <option key={opt.value} value={opt.value}>
              {opt.label}
            </option>
          ))}
        </select>
        <select
          className="input"
          aria-label="Link direction"
          value={draft.direction}
          onChange={(e) => updateField('direction', e.target.value)}
        >
          <option value="bidirectional">⇄ Bidirectional</option>
          <option value="pull">↙ Pull</option>
          <option value="send">↗ Send</option>
        </select>
      </div>

      <div className="prim-form-grid">
        <input
          className="input"
          maxLength={80}
          placeholder="Link title"
          data-testid="prim-link-title-input"
          value={draft.title}
          onChange={(e) => updateField('title', e.target.value)}
          required
        />
        <select
          className="input"
          aria-label="Surface face"
          value={draft.face}
          onChange={(e) => updateField('face', e.target.value)}
        >
          {FACE_OPTIONS.map((f) => (
            <option key={f} value={f}>
              Surface: {f}
            </option>
          ))}
        </select>
      </div>

      {(draft.linkType === 'land' || draft.linkType === 'transport') && (
        <input
          className="input mono"
          placeholder="Target Land ID (e.g. GLAND-9Q9P1)"
          value={draft.targetParcelId}
          onChange={(e) => updateField('targetParcelId', e.target.value)}
        />
      )}

      <input
        className="input"
        type="url"
        placeholder="https:// destination URL"
        data-testid="prim-link-url-input"
        value={draft.targetUrl}
        onChange={(e) => updateField('targetUrl', e.target.value)}
        required={draft.linkType !== 'land' && draft.linkType !== 'transport'}
      />

      {(draft.linkType === 'media' || draft.linkType === 'old_medium') && (
        <div className="prim-media-box">
          <label className="prim-inline-field">
            <span>Low-res preview image (auto-resized ≤512px / 150 KB)</span>
            <input
              type="file"
              accept="image/png,image/jpeg,image/webp,image/gif"
              onChange={handlePreviewFileChange}
            />
          </label>
          {draft.preview && (
            <img
              src={draft.preview.dataUrl}
              alt="Low-res media preview"
              className="prim-thumb-preview"
            />
          )}
          <select
            className="input"
            aria-label="Higher-resolution viewing policy"
            value={draft.fullResPolicy}
            onChange={(e) => updateField('fullResPolicy', e.target.value)}
          >
            <option value="creator_url">Full-res via Creator URL</option>
            <option value="linked_app">Full-res via Linked App</option>
            <option value="on_land_unlock">Full-res unlocked On-Land</option>
          </select>
        </div>
      )}

      <label className="gov-check-row">
        <input
          type="checkbox"
          checked={draft.isHidden}
          onChange={(e) => updateField('isHidden', e.target.checked)}
        />
        <span>Hidden Link (revealed when a Trigger fires)</span>
      </label>

      {draft.isHidden && triggers.length > 0 && (
        <select
          className="input"
          aria-label="Bind unlock to a Trigger"
          value={draft.unlockTriggerId}
          onChange={(e) => updateField('unlockTriggerId', e.target.value)}
        >
          <option value="">Optional: bind unlock to a Trigger…</option>
          {triggers.map((t) => (
            <option key={t.id} value={t.id}>
              {t.name}
            </option>
          ))}
        </select>
      )}

      <div className="prim-form-footer">
        {typeof onCancel === 'function' && (
          <button
            type="button"
            className="btn btn-xs btn-outline"
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          className={`btn btn-primary btn-sm${busy ? ' is-spray-pending' : ''}`}
          data-testid="prim-link-submit-btn"
          disabled={disabled || busy || !draft.title.trim()}
        >
          {busy ? (
            <SprayCanPendingLoader size={15} label="Attaching…" />
          ) : isProposalRole ? (
            'Submit Link Proposal'
          ) : (
            'Attach Link'
          )}
        </button>
      </div>
    </form>
  );
}
