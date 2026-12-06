import React, { useEffect, useRef, useState } from 'react';
import { EmojiInput } from '../EmojiField.jsx';
import SprayCanPendingLoader from '../SprayCanPendingLoader.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Separate top-level identity editor panel for Model Name + Desc and Land Name + Desc.
 * Completely independent from the Modify spatial/transform panel:
 * - Authorized users can click and edit Name or Desc directly at the top of the view.
 * - Clicking off of the model or land fields (or pressing Enter) automatically saves changes!
 * - Pressing Escape reverts the unsaved text change.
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
  landDisplayName = 'Land',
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
  const [modelJustSaved, setModelJustSaved] = useState(false);
  const [landJustSaved, setLandJustSaved] = useState(false);
  const [modelSaveError, setModelSaveError] = useState('');
  const [landSaveError, setLandSaveError] = useState('');
  const modelSavingRef = useRef(false);
  const landSavingRef = useRef(false);
  const skipNextModelBlurSaveRef = useRef(false);
  const skipNextLandBlurSaveRef = useRef(false);

  const modelDirty =
    String(modelTitle ?? '') !== String(savedModelTitle ?? '') ||
    String(modelDesc ?? '') !== String(savedModelDesc ?? '');
  const landDirty =
    String(landName ?? '') !== String(savedLandName ?? '') ||
    String(landDesc ?? '') !== String(savedLandDesc ?? '');

  useEffect(() => {
    if (!modelDirty) setModelSaveError('');
  }, [modelDirty]);

  useEffect(() => {
    if (!landDirty) setLandSaveError('');
  }, [landDirty]);

  const commitModelSave = async () => {
    if (!canEditModel || !modelDirty || !onSaveModel || modelBusy || modelSavingRef.current) return;
    modelSavingRef.current = true;
    setModelSaveError('');
    try {
      const res = await onSaveModel();
      if (res?.ok !== false) {
        setModelJustSaved(true);
        setTimeout(() => setModelJustSaved(false), 2200);
      } else if (res?.error) {
        setModelSaveError(String(res.error));
      }
    } catch (err) {
      setModelSaveError(err?.message || 'Could not save model name/description.');
    } finally {
      modelSavingRef.current = false;
    }
  };

  const commitLandSave = async () => {
    if (!canEditLand || !landDirty || !onSaveLand || landBusy || landSavingRef.current) return;
    landSavingRef.current = true;
    setLandSaveError('');
    try {
      const res = await onSaveLand();
      if (res?.ok !== false) {
        setLandJustSaved(true);
        setTimeout(() => setLandJustSaved(false), 2200);
      } else if (res?.error) {
        setLandSaveError(String(res.error));
      }
    } catch (err) {
      setLandSaveError(err?.message || 'Could not save land name/description.');
    } finally {
      landSavingRef.current = false;
    }
  };

  const handleModelFieldsBlur = (e) => {
    if (skipNextModelBlurSaveRef.current) {
      skipNextModelBlurSaveRef.current = false;
      return;
    }
    const nextFocus = e?.relatedTarget || null;
    if (nextFocus && e?.currentTarget?.contains?.(nextFocus)) {
      return;
    }
    commitModelSave();
  };

  const handleLandFieldsBlur = (e) => {
    if (skipNextLandBlurSaveRef.current) {
      skipNextLandBlurSaveRef.current = false;
      return;
    }
    const nextFocus = e?.relatedTarget || null;
    if (nextFocus && e?.currentTarget?.contains?.(nextFocus)) {
      return;
    }
    commitLandSave();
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
          <div className="sculpture-identity-fields" onBlur={handleModelFieldsBlur}>
            <EmojiInput
              ref={inputRef}
              className="input sculpture-inline-name-input"
              data-testid="inline-model-name-input"
              aria-label="Artwork title"
              maxLength={48}
              value={modelTitle}
              onChange={(e) => {
                setModelJustSaved(false);
                setModelSaveError('');
                onChangeModelTitle?.(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  skipNextModelBlurSaveRef.current = true;
                  onDiscardModel?.();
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
                setModelSaveError('');
                onChangeModelDesc?.(e.target.value);
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  e.currentTarget.blur();
                } else if (e.key === 'Escape') {
                  e.preventDefault();
                  skipNextModelBlurSaveRef.current = true;
                  onDiscardModel?.();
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

      {canEditModel && (modelBusy || modelJustSaved || modelSaveError) && (
        <div
          className={`sculpture-inline-save-prompt ${
            modelSaveError ? 'is-error' : modelJustSaved && !modelDirty ? 'is-saved' : ''
          }`.trim()}
          data-testid="inline-model-save-prompt"
          role={modelSaveError ? 'alert' : 'status'}
        >
          {modelBusy ? (
            <SprayCanPendingLoader
              size={14}
              label="Saving model name & description…"
              testId="inline-model-save-spray-loader"
            />
          ) : modelSaveError ? (
            <span>⚠️ {modelSaveError}</span>
          ) : (
            <span>✅ Model name &amp; description saved.</span>
          )}
        </div>
      )}

      {/* Land Name + Desc Row */}
      {hasLand && (
        <>
          <div className="sculpture-identity-row" data-testid="inline-land-identity-row">
            <span className="sculpture-identity-tag is-land" title="Land">
              <XeroIcon emoji="📍" size={14} />
              <span>Land</span>
            </span>
            {canEditLand ? (
              <div className="sculpture-identity-fields" onBlur={handleLandFieldsBlur}>
                <EmojiInput
                  className="input sculpture-inline-name-input"
                  data-testid="inline-land-name-input"
                  aria-label="Land name"
                  maxLength={48}
                  value={landName}
                  onChange={(e) => {
                    setLandJustSaved(false);
                    setLandSaveError('');
                    onChangeLandName?.(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      skipNextLandBlurSaveRef.current = true;
                      onDiscardLand?.();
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
                    setLandSaveError('');
                    onChangeLandDesc?.(e.target.value);
                  }}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      e.preventDefault();
                      e.currentTarget.blur();
                    } else if (e.key === 'Escape') {
                      e.preventDefault();
                      skipNextLandBlurSaveRef.current = true;
                      onDiscardLand?.();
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

          {canEditLand && (landBusy || landJustSaved || landSaveError) && (
            <div
              className={`sculpture-inline-save-prompt ${
                landSaveError ? 'is-error' : landJustSaved && !landDirty ? 'is-saved' : ''
              }`.trim()}
              data-testid="inline-land-save-prompt"
              role={landSaveError ? 'alert' : 'status'}
            >
              {landBusy ? (
                <SprayCanPendingLoader
                  size={14}
                  label="Saving land name & description…"
                  testId="inline-land-save-spray-loader"
                />
              ) : landSaveError ? (
                <span>⚠️ {landSaveError}</span>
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
