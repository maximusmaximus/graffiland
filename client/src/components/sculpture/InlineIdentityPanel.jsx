import React, { useEffect, useState } from 'react';
import { EmojiInput } from '../EmojiField.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Separate top-level identity editor panel for Model Name + Desc and Land Name + Desc.
 * Completely independent from the Modify spatial/transform panel:
 * - Authorized users can always click and edit Name or Desc directly at the top of the view.
 * - Clicking off (blur) after making edits displays a compact inline prompt to Save or Discard.
 */
export default function InlineIdentityPanel({
  modelTitle = '',
  modelDesc = '',
  savedModelTitle = '',
  savedModelDesc = '',
  canEditModel = false,
  onChangeModelTitle = null,
  onChangeModelDesc = null,
  onSaveModel = null,
  onDiscardModel = null,
  modelBusy = false,
  hasLand = false,
  landName = '',
  landDisplayName = 'Virtual Land',
  landDesc = '',
  savedLandName = '',
  savedLandDesc = '',
  canEditLand = false,
  onChangeLandName = null,
  onChangeLandDesc = null,
  onSaveLand = null,
  onDiscardLand = null,
  landBusy = false,
  inputRef = null
}) {
  const [modelPromptVisible, setModelPromptVisible] = useState(false);
  const [landPromptVisible, setLandPromptVisible] = useState(false);
  const [modelJustSaved, setModelJustSaved] = useState(false);
  const [landJustSaved, setLandJustSaved] = useState(false);

  const modelDirty =
    String(modelTitle ?? '') !== String(savedModelTitle ?? '') ||
    String(modelDesc ?? '') !== String(savedModelDesc ?? '');
  const landDirty =
    String(landName ?? '') !== String(savedLandName ?? '') ||
    String(landDesc ?? '') !== String(savedLandDesc ?? '');

  useEffect(() => {
    if (!modelDirty) setModelPromptVisible(false);
  }, [modelDirty]);

  useEffect(() => {
    if (!landDirty) setLandPromptVisible(false);
  }, [landDirty]);

  const handleModelBlur = () => {
    if (canEditModel && modelDirty) {
      setModelPromptVisible(true);
    }
  };

  const handleLandBlur = () => {
    if (canEditLand && landDirty) {
      setLandPromptVisible(true);
    }
  };

  const handleConfirmSaveModel = async () => {
    if (!onSaveModel || modelBusy) return;
    const res = await onSaveModel();
    if (res?.ok !== false) {
      setModelPromptVisible(false);
      setModelJustSaved(true);
      setTimeout(() => setModelJustSaved(false), 2200);
    }
  };

  const handleConfirmSaveLand = async () => {
    if (!onSaveLand || landBusy) return;
    const res = await onSaveLand();
    if (res?.ok !== false) {
      setLandPromptVisible(false);
      setLandJustSaved(true);
      setTimeout(() => setLandJustSaved(false), 2200);
    }
  };

  const handleDiscardModelClick = () => {
    setModelPromptVisible(false);
    onDiscardModel?.();
  };

  const handleDiscardLandClick = () => {
    setLandPromptVisible(false);
    onDiscardLand?.();
  };

  return (
    <div
      className="sculpture-identity-panel"
      data-testid="sculpture-identity-panel"
      role="region"
      aria-label="Artwork and Land Name and Description"
    >
      {/* Model Name + Desc Row */}
      <div className="sculpture-identity-row" data-testid="inline-model-identity-row">
        <span className="sculpture-identity-tag" title="3D Artwork / Model">
          <XeroIcon emoji="🧊" size={14} />
          <span>Model</span>
        </span>
        {canEditModel ? (
          <div className="sculpture-identity-fields">
            <EmojiInput
              ref={inputRef}
              className="input sculpture-inline-name-input"
              data-testid="inline-model-name-input"
              aria-label="Artwork title"
              maxLength={48}
              value={modelTitle}
              onChange={(e) => {
                setModelJustSaved(false);
                onChangeModelTitle?.(e.target.value);
              }}
              onBlur={handleModelBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              placeholder="Model name"
            />
            <EmojiInput
              className="input sculpture-inline-desc-input"
              data-testid="inline-model-desc-input"
              aria-label="Artwork description"
              maxLength={240}
              value={modelDesc}
              onChange={(e) => {
                setModelJustSaved(false);
                onChangeModelDesc?.(e.target.value);
              }}
              onBlur={handleModelBlur}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                }
              }}
              placeholder="Add description…"
            />
          </div>
        ) : (
          <div className="sculpture-identity-readonly">
            <strong className="sculpture-identity-readonly-name" data-testid="inline-model-name-text">
              {modelTitle || '3D Artwork'}
            </strong>
            {modelDesc && (
              <span className="sculpture-identity-readonly-desc" data-testid="inline-model-desc-text">
                {modelDesc}
              </span>
            )}
          </div>
        )}
      </div>

      {canEditModel && (modelPromptVisible || modelJustSaved) && (
        <div
          className={`sculpture-inline-save-prompt ${modelJustSaved && !modelDirty ? 'is-saved' : ''}`}
          data-testid="inline-model-save-prompt"
          role="status"
        >
          {modelDirty ? (
            <>
              <span>Unsaved model name/description — save changes?</span>
              <div className="sculpture-inline-save-actions">
                <button
                  type="button"
                  className="btn btn-xs btn-primary"
                  data-testid="inline-model-save-btn"
                  disabled={modelBusy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleConfirmSaveModel}
                >
                  {modelBusy ? 'Saving…' : '💾 Save'}
                </button>
                <button
                  type="button"
                  className="btn btn-xs"
                  data-testid="inline-model-discard-btn"
                  disabled={modelBusy}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={handleDiscardModelClick}
                >
                  Discard
                </button>
              </div>
            </>
          ) : (
            <span>✅ Model name &amp; description saved.</span>
          )}
        </div>
      )}

      {/* Land Name + Desc Row */}
      {hasLand && (
        <>
          <div className="sculpture-identity-row" data-testid="inline-land-identity-row">
            <span className="sculpture-identity-tag is-land" title="Virtual Land">
              <XeroIcon emoji="📍" size={14} />
              <span>Land</span>
            </span>
            {canEditLand ? (
              <div className="sculpture-identity-fields">
                <EmojiInput
                  className="input sculpture-inline-name-input"
                  data-testid="inline-land-name-input"
                  aria-label="Land name"
                  maxLength={48}
                  value={landName}
                  onChange={(e) => {
                    setLandJustSaved(false);
                    onChangeLandName?.(e.target.value);
                  }}
                  onBlur={handleLandBlur}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder={landDisplayName || 'Land name'}
                />
                <EmojiInput
                  className="input sculpture-inline-desc-input"
                  data-testid="inline-land-desc-input"
                  aria-label="Land description"
                  maxLength={240}
                  value={landDesc}
                  onChange={(e) => {
                    setLandJustSaved(false);
                    onChangeLandDesc?.(e.target.value);
                  }}
                  onBlur={handleLandBlur}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    }
                  }}
                  placeholder="Add land description…"
                />
              </div>
            ) : (
              <div className="sculpture-identity-readonly">
                <strong className="sculpture-identity-readonly-name" data-testid="inline-land-name-text">
                  {landDisplayName}
                </strong>
                {landDesc && (
                  <span className="sculpture-identity-readonly-desc" data-testid="inline-land-desc-text">
                    {landDesc}
                  </span>
                )}
              </div>
            )}
          </div>

          {canEditLand && (landPromptVisible || landJustSaved) && (
            <div
              className={`sculpture-inline-save-prompt ${landJustSaved && !landDirty ? 'is-saved' : ''}`}
              data-testid="inline-land-save-prompt"
              role="status"
            >
              {landDirty ? (
                <>
                  <span>Unsaved land name/description — save changes?</span>
                  <div className="sculpture-inline-save-actions">
                    <button
                      type="button"
                      className="btn btn-xs btn-primary"
                      data-testid="inline-land-save-btn"
                      disabled={landBusy}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleConfirmSaveLand}
                    >
                      {landBusy ? 'Saving…' : '💾 Save'}
                    </button>
                    <button
                      type="button"
                      className="btn btn-xs"
                      data-testid="inline-land-discard-btn"
                      disabled={landBusy}
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={handleDiscardLandClick}
                    >
                      Discard
                    </button>
                  </div>
                </>
              ) : (
                <span>✅ Land name &amp; description saved.</span>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}
