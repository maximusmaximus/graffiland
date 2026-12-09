import React, { useEffect, useState } from 'react';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import {
  ACTION_TYPE_OPTIONS,
  buildEmptyTriggerDraft,
  PRIMARY_ACTION_VALUES,
  TRIGGER_TYPE_OPTIONS,
  triggerToFormDraft
} from './primitivesConstants.js';

export default function TriggerForm({
  mode = 'create',
  initialTrigger = null,
  links = [],
  boundHiddenLinkCount = 0,
  isProposalRole = false,
  busy = false,
  disabled = false,
  onSubmit,
  onCancel,
  onAttachHiddenLink = null
}) {
  const isEdit = mode === 'edit';
  const [draft, setDraft] = useState(() =>
    isEdit ? triggerToFormDraft(initialTrigger) : buildEmptyTriggerDraft()
  );

  useEffect(() => {
    setDraft(isEdit ? triggerToFormDraft(initialTrigger) : buildEmptyTriggerDraft());
  }, [isEdit, initialTrigger]);

  const updateField = (key, value) => {
    setDraft((prev) => ({ ...prev, [key]: value }));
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
    if (!draft.name.trim() || disabled || busy) return;
    onSubmit?.(draft);
  };

  const actionOptions = ACTION_TYPE_OPTIONS.filter(
    (opt) => PRIMARY_ACTION_VALUES.has(opt.value) || opt.value === draft.actionType
  );
  const selectedActionMeta = ACTION_TYPE_OPTIONS.find((opt) => opt.value === draft.actionType);
  const urlLinks = (links || []).filter((l) => l && l.id && l.targetUrl);

  const formTitle = isEdit
    ? isProposalRole
      ? 'Propose Trigger Edit'
      : 'Edit Trigger'
    : isProposalRole
      ? 'Propose Trigger'
      : 'Add Trigger';

  const roleNote = isProposalRole
    ? 'Routes to Trigger queue for approval'
    : isEdit
      ? 'Updates immediately · preserves fire count'
      : 'Activates immediately';

  const submitLabel = isEdit
    ? isProposalRole
      ? 'Submit Edit Proposal'
      : 'Save Changes'
    : isProposalRole
      ? 'Submit Trigger Proposal'
      : 'Save Trigger';

  return (
    <form
      className={`prim-form ${isEdit ? 'is-edit-form' : ''}`.trim()}
      data-testid={isEdit ? `prim-edit-trigger-form-${initialTrigger?.id || ''}` : 'prim-add-trigger-form'}
      onSubmit={handleSubmit}
      onKeyDown={handleKeyDown}
    >
      <div className="prim-form-title">
        <strong>{formTitle}</strong>
        <span className="prim-role-note">{roleNote}</span>
      </div>

      <label className="prim-inline-field">
        <span>Name</span>
        <input
          className="input"
          maxLength={80}
          placeholder="Trigger name (e.g. SoundCloud Link, Secret Doorbell)"
          data-testid={isEdit ? 'prim-edit-trigger-name-input' : 'prim-trigger-name-input'}
          value={draft.name}
          onChange={(e) => updateField('name', e.target.value)}
          required
          autoFocus={isEdit}
        />
      </label>

      <div className="prim-form-grid">
        <label className="prim-inline-field">
          <span>When</span>
          <select
            className="input"
            aria-label="Trigger type"
            data-testid={isEdit ? 'prim-edit-trigger-type-select' : 'prim-trigger-type-select'}
            value={draft.triggerType}
            onChange={(e) => updateField('triggerType', e.target.value)}
          >
            {TRIGGER_TYPE_OPTIONS.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>

        <label className="prim-inline-field">
          <span>Action</span>
          <select
            className="input"
            aria-label="Trigger action"
            data-testid={isEdit ? 'prim-edit-trigger-action-select' : 'prim-trigger-action-select'}
            value={draft.actionType}
            onChange={(e) => updateField('actionType', e.target.value)}
          >
            {actionOptions.map((opt) => (
              <option key={opt.value} value={opt.value}>
                {opt.label}
              </option>
            ))}
          </select>
        </label>
      </div>

      {selectedActionMeta?.hint && (
        <div className="prim-field-hint">{selectedActionMeta.hint}</div>
      )}

      {draft.actionType === 'open_link' && (
        <div className="prim-subbox">
          <label className="prim-inline-field">
            <span>Destination URL (https://)</span>
            <input
              className="input"
              type="url"
              placeholder="https://soundcloud.com/..."
              data-testid={isEdit ? 'prim-edit-trigger-url-input' : 'prim-trigger-url-input'}
              value={draft.actionUrl}
              onChange={(e) => updateField('actionUrl', e.target.value)}
            />
          </label>
          {urlLinks.length > 0 && (
            <label className="prim-inline-field">
              <span>Or use an attached Surface Link</span>
              <select
                className="input"
                aria-label="Target Surface Link"
                value={draft.actionLinkId}
                onChange={(e) => {
                  const nextId = e.target.value;
                  updateField('actionLinkId', nextId);
                  if (nextId && !draft.actionUrl.trim()) {
                    const found = urlLinks.find((l) => l.id === nextId);
                    if (found?.targetUrl) updateField('actionUrl', found.targetUrl);
                  }
                }}
              >
                <option value="">None (use URL above)</option>
                {urlLinks.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.title}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
      )}

      {draft.actionType === 'notify' && (
        <label className="prim-inline-field">
          <span>Notice message (optional)</span>
          <input
            className="input"
            maxLength={240}
            placeholder="Message shown when visitors fire this trigger"
            data-testid={isEdit ? 'prim-edit-trigger-msg-input' : 'prim-trigger-msg-input'}
            value={draft.actionMessage}
            onChange={(e) => updateField('actionMessage', e.target.value)}
          />
        </label>
      )}

      {draft.actionType === 'reveal_hidden' && isEdit && (
        <div className="prim-subbox prim-subbox-inline">
          <span className="prim-field-hint">
            {boundHiddenLinkCount > 0
              ? `🔗 ${boundHiddenLinkCount} hidden Link${boundHiddenLinkCount === 1 ? '' : 's'} bound to this trigger.`
              : 'No hidden Surface Links are bound to this trigger yet.'}
          </span>
          {typeof onAttachHiddenLink === 'function' && initialTrigger?.id && (
            <button
              type="button"
              className="btn btn-xs btn-outline"
              onClick={() => onAttachHiddenLink(initialTrigger)}
            >
              + Attach Hidden Link
            </button>
          )}
        </div>
      )}

      {draft.triggerType === 'chat_command' && (
        <label className="prim-inline-field">
          <span>Chat command</span>
          <input
            className="input mono"
            placeholder="/open"
            data-testid={isEdit ? 'prim-edit-trigger-cmd-input' : 'prim-trigger-cmd-input'}
            value={draft.chatCommand}
            onChange={(e) => updateField('chatCommand', e.target.value)}
            required
          />
        </label>
      )}

      <div className="prim-form-grid">
        <label className="prim-inline-field">
          <span>Description (optional)</span>
          <input
            className="input"
            maxLength={320}
            placeholder="Short description for visitors"
            data-testid={isEdit ? 'prim-edit-trigger-desc-input' : 'prim-trigger-desc-input'}
            value={draft.description}
            onChange={(e) => updateField('description', e.target.value)}
          />
        </label>

        {draft.triggerType === 'proximity_enter' ? (
          <label className="prim-inline-field">
            <span>Radius (meters)</span>
            <input
              type="number"
              className="input"
              min={0.5}
              max={50}
              step={0.5}
              value={draft.proximityRadiusM}
              onChange={(e) => updateField('proximityRadiusM', Number(e.target.value || 4))}
            />
          </label>
        ) : (
          <label className="prim-inline-field">
            <span>Cooldown (seconds)</span>
            <input
              type="number"
              className="input"
              min={0}
              max={86400}
              step={1}
              data-testid={isEdit ? 'prim-edit-trigger-cooldown-input' : 'prim-trigger-cooldown-input'}
              value={draft.cooldownSec}
              onChange={(e) => updateField('cooldownSec', Math.max(0, Number(e.target.value || 0)))}
            />
          </label>
        )}
      </div>

      {draft.triggerType === 'proximity_enter' && (
        <label className="prim-inline-field">
          <span>Cooldown (seconds)</span>
          <input
            type="number"
            className="input"
            min={0}
            max={86400}
            step={1}
            data-testid={isEdit ? 'prim-edit-trigger-cooldown-input' : 'prim-trigger-cooldown-input'}
            value={draft.cooldownSec}
            onChange={(e) => updateField('cooldownSec', Math.max(0, Number(e.target.value || 0)))}
          />
        </label>
      )}

      <label className="gov-check-row">
        <input
          type="checkbox"
          data-testid={isEdit ? 'prim-edit-trigger-hidden-checkbox' : 'prim-trigger-hidden-checkbox'}
          checked={draft.isHidden}
          onChange={(e) => updateField('isHidden', e.target.checked)}
        />
        <span>Hidden Trigger (unlocked via chat command or secret key)</span>
      </label>

      {draft.isHidden && (
        <div className="prim-form-grid">
          <input
            className="input"
            placeholder={
              isEdit && draft.hasExistingSecret
                ? 'Leave blank to keep current secret'
                : 'Secret phrase or key'
            }
            data-testid={isEdit ? 'prim-edit-trigger-secret-input' : 'prim-trigger-secret-input'}
            value={draft.unlockSecret}
            onChange={(e) => updateField('unlockSecret', e.target.value)}
            required={
              draft.triggerType !== 'chat_command' && !(isEdit && draft.hasExistingSecret)
            }
          />
          <input
            className="input"
            maxLength={140}
            placeholder="Public clue / hint (optional)"
            value={draft.unlockHint}
            onChange={(e) => updateField('unlockHint', e.target.value)}
          />
        </div>
      )}

      <div className="prim-form-footer">
        {typeof onCancel === 'function' && (
          <button
            type="button"
            className="btn btn-xs btn-outline"
            data-testid={isEdit ? 'prim-edit-trigger-cancel-btn' : 'prim-trigger-cancel-btn'}
            disabled={busy}
            onClick={onCancel}
          >
            Cancel
          </button>
        )}
        <button
          type="submit"
          className={`btn btn-primary btn-sm${busy ? ' is-spray-pending' : ''}`}
          data-testid={isEdit ? 'prim-edit-trigger-submit-btn' : 'prim-trigger-submit-btn'}
          disabled={disabled || busy || !draft.name.trim()}
        >
          {busy ? (
            <SprayCanPendingLoader
              size={14}
              label="Saving…"
              testId={isEdit ? 'primitives-edit-spray-loader' : 'primitives-save-spray-loader'}
            />
          ) : (
            submitLabel
          )}
        </button>
      </div>
    </form>
  );
}
