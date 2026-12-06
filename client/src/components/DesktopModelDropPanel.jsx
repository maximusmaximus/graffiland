import React, { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';
import {
  computeMaxHeightForFootprint,
  normalizeRotationDeg,
  validateLandTitle
} from '../../../shared/landVolume.mjs';
import {
  MAX_ARTWORK_SCALE,
  MIN_ARTWORK_SCALE
} from '../../../shared/sculpturePlacement.mjs';
import { api } from '../utils/api.js';
import {
  AUTO_SCALE_MAX_LAND_FRACTION,
  computeAutoScaleToLandFraction,
  computeMaxSquareLandDimensions,
  computeTightLandForModel,
  formatModelBytes,
  MODEL_FILE_ACCEPT_ATTR,
  validateDropArtworkTitle,
  validateDropDescription
} from '../utils/desktopModelDrop.js';
import {
  formatArea,
  formatDimensionTriple,
  formatSculptureDimensionTriple,
  formatShortLength,
  formatVolume,
  getLengthUnitSuffix,
  useMeasurementUnits
} from '../utils/measurementUnits.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import { EmojiInput } from './EmojiField.jsx';
import InfoTip from './InfoTip.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import XeroIcon from './XeroIcon.jsx';

function clampNum(val, min, max, fallback) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, n));
}

function round4(n) {
  return Math.round(Number(n || 0) * 10000) / 10000;
}

function formatScaleLabel(scale) {
  const n = Number(scale || 1);
  if (n >= 10) return `${n.toFixed(1)}×`;
  if (n >= 1) return `${n.toFixed(2)}×`;
  if (n >= 0.1) return `${n.toFixed(3)}×`;
  return `${n.toFixed(4)}×`;
}

// Logarithmic slider mapping so both 0.001x millimeter STLs and 60x tiny GLBs feel smooth
function scaleToSlider(scale, minS, maxS) {
  const safeMin = Math.max(MIN_ARTWORK_SCALE, minS);
  const safeMax = Math.max(safeMin * 1.01, maxS);
  const clamped = Math.min(safeMax, Math.max(safeMin, Number(scale) || safeMin));
  const t = (Math.log(clamped) - Math.log(safeMin)) / (Math.log(safeMax) - Math.log(safeMin));
  return Math.round(t * 1000);
}

function sliderToScale(pos, minS, maxS) {
  const safeMin = Math.max(MIN_ARTWORK_SCALE, minS);
  const safeMax = Math.max(safeMin * 1.01, maxS);
  const t = Math.min(1, Math.max(0, Number(pos) / 1000));
  return round4(Math.exp(Math.log(safeMin) + t * (Math.log(safeMax) - Math.log(safeMin))));
}

/**
 * Unified single-view Desktop Map editor for a dropped 3D model + its draft Land boundary,
 * plus the focused "Done -> Name & Finish" modal step before minting.
 */
export default function DesktopModelDropPanel({
  stagedModel,
  draft,
  fit = null,
  limits: rawLimits = null,
  cameraBearingDeg = 315,
  user = null,
  mintBusy = false,
  mintStepLabel = '',
  mintError = '',
  alreadyMintedParcel = null,
  keepFittedOnLandResize = true,
  onToggleKeepFitted,
  onUpdateModelTransform,
  onUpdateStagedMeta,
  onUpdateDraft,
  onMoveToOpenSpot,
  onShrinkLandToClear,
  onReplaceFile,
  onDoneToNaming,
  onBackToAdjust,
  onSubmitMint,
  onRequestSignIn,
  onCancel,
  checkLandNameFn = null
}) {
  const { unitSystem } = useMeasurementUnits();
  const unitSuffix = getLengthUnitSuffix(unitSystem);
  const replaceInputRef = useRef(null);
  const [showTilt, setShowTilt] = useState(false);
  const [landNameStatus, setLandNameStatus] = useState({
    state: 'empty',
    name: '',
    message: ''
  });

  const limits = useMemo(
    () => ({ ...LAND_VOLUME_LIMITS, ...(rawLimits || {}) }),
    [rawLimits]
  );
  const maxSquareLand = useMemo(() => computeMaxSquareLandDimensions(limits), [limits]);

  const phase = stagedModel?.phase === 'name' ? 'name' : 'adjust';
  const landNameRaw = draft?.customName || '';
  const modelTitleRaw = stagedModel?.modelTitle ?? stagedModel?.suggestedTitle ?? '';
  const descRaw = stagedModel?.description ?? '';

  // Live uniqueness check for the Land title during the Finish & Name step
  useEffect(() => {
    if (!stagedModel || phase !== 'name') return undefined;
    if (alreadyMintedParcel?.parcelId) {
      setLandNameStatus({
        state: 'available',
        name: alreadyMintedParcel.customName || landNameRaw.trim(),
        message: 'Land already minted'
      });
      return undefined;
    }
    const local = validateLandTitle(landNameRaw);
    if (!local.ok) {
      setLandNameStatus({
        state: landNameRaw.trim() ? 'invalid' : 'empty',
        name: local.normalized,
        message: local.error
      });
      return undefined;
    }
    let cancelled = false;
    setLandNameStatus({
      state: 'checking',
      name: local.normalized,
      message: 'Checking availability…'
    });
    const timer = window.setTimeout(async () => {
      try {
        const checker = checkLandNameFn || ((name) => api.checkLandName(name));
        const res = await checker(local.normalized);
        if (cancelled) return;
        if (res?.available) {
          setLandNameStatus({
            state: 'available',
            name: local.normalized,
            message: 'Land name is available'
          });
        } else {
          setLandNameStatus({
            state: 'taken',
            name: local.normalized,
            message: res?.reason || `"${local.normalized}" is already taken.`
          });
        }
      } catch {
        if (cancelled) return;
        setLandNameStatus({
          state: 'available',
          name: local.normalized,
          message: ''
        });
      }
    }, 220);
    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [stagedModel, phase, landNameRaw, checkLandNameFn, alreadyMintedParcel]);

  // Escape closes naming step back to adjust (when not busy minting)
  useEffect(() => {
    if (phase !== 'name') return undefined;
    const onKeyDown = (ev) => {
      if (ev.key === 'Escape' && !mintBusy) {
        ev.preventDefault();
        onBackToAdjust?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [phase, mintBusy, onBackToAdjust]);

  if (!stagedModel || !draft) return null;

  const t = stagedModel.transform || {
    scale: 1,
    dx: 0,
    dy: 0,
    dz: 0,
    yaw: 0,
    pitch: 0,
    roll: 0
  };
  const activeWidth = clampNum(
    draft.widthMeters,
    limits.minWidthMeters,
    limits.maxWidthMeters,
    maxSquareLand.widthMeters
  );
  const activeDepth = clampNum(
    draft.depthMeters,
    limits.minDepthMeters,
    limits.maxDepthMeters,
    maxSquareLand.depthMeters
  );
  const maxHeightInfo = computeMaxHeightForFootprint({
    widthMeters: activeWidth,
    depthMeters: activeDepth,
    limits
  });
  const activeHeight = clampNum(
    draft.heightMeters,
    limits.minHeightMeters,
    maxHeightInfo.heightMeters,
    limits.defaultHeightMeters
  );
  const activeRotation = normalizeRotationDeg(draft.rotationDeg || 0);
  const activeArea = Math.round(activeWidth * activeDepth);
  const activeVol = Math.round(activeArea * activeHeight);
  const areaPct = Math.min(100, Math.round((activeArea / limits.maxFootprintAreaSqM) * 100));
  const volPct = Math.min(100, Math.round((activeVol / limits.maxVolumeCubicM) * 100));

  const maxSafeScale = Number(fit?.maxSafeScale || 0);
  const sliderMaxScale = Math.min(
    MAX_ARTWORK_SCALE,
    Math.max(
      MIN_ARTWORK_SCALE * 10,
      Number(t.scale || 1) * 1.5,
      maxSafeScale > 0 ? maxSafeScale * 1.15 : 10
    )
  );
  const sliderMinScale = Math.max(
    MIN_ARTWORK_SCALE,
    Math.min(Number(t.scale || 1) * 0.1, maxSafeScale > 0 ? maxSafeScale * 0.04 : 0.05)
  );

  const halfW = Math.max(0.5, Number((activeWidth / 2 - 0.1).toFixed(2)));
  const halfD = Math.max(0.5, Number((activeDepth / 2 - 0.1).toFixed(2)));
  const scaledDims = fit?.scaledDimensions || {
    widthMeters: stagedModel.bbox.width * t.scale,
    depthMeters: stagedModel.bbox.depth * t.scale,
    heightMeters: stagedModel.bbox.height * t.scale
  };
  const maxElevationY = Math.max(
    0,
    Number(Math.max(0, activeHeight - (scaledDims.heightMeters || 0) - 0.05).toFixed(2))
  );

  const modelFits = Boolean(fit?.fits);
  const hasOverlap = Boolean(draft.hasOverlap);
  const landGeomValid = draft.valid !== false;
  const canClickDone = modelFits && !hasOverlap && landGeomValid && !mintBusy;

  const modelTitleCheck = validateDropArtworkTitle(modelTitleRaw);
  const descCheck = validateDropDescription(descRaw);
  const landTitleReady = Boolean(alreadyMintedParcel?.parcelId) || landNameStatus.state === 'available';
  const canSubmitMint = Boolean(
    user?.id &&
      landTitleReady &&
      modelTitleCheck.ok &&
      descCheck.ok &&
      (alreadyMintedParcel?.parcelId || (landGeomValid && !hasOverlap)) &&
      modelFits &&
      !mintBusy
  );

  const applyFractionScale = (targetVol, fraction) => {
    const res = computeAutoScaleToLandFraction({
      bbox: stagedModel.bbox,
      parcelVolume: targetVol,
      yaw: t.yaw,
      pitch: t.pitch,
      roll: t.roll,
      fraction
    });
    onUpdateModelTransform?.({
      scale: res.scale,
      dx: 0,
      dz: 0,
      dy: Math.min(Math.max(0, t.dy || 0), Math.max(0, (targetVol.heightMeters || activeHeight) - res.scaledDimensions.heightMeters - 0.05))
    });
  };

  const applyFitInsideCurrentLand = () => {
    const safe =
      maxSafeScale >= MIN_ARTWORK_SCALE
        ? round4(Math.max(MIN_ARTWORK_SCALE, maxSafeScale * 0.96))
        : computeAutoScaleToLandFraction({
            bbox: stagedModel.bbox,
            parcelVolume: { widthMeters: activeWidth, depthMeters: activeDepth, heightMeters: activeHeight },
            yaw: t.yaw,
            pitch: t.pitch,
            roll: t.roll,
            fraction: 0.9
          }).scale;
    onUpdateModelTransform?.({ scale: safe, dx: 0, dy: 0, dz: 0 });
  };

  const handleLandResize = (patch, options = undefined) => {
    const nextW = patch.widthMeters ?? activeWidth;
    const nextD = patch.depthMeters ?? activeDepth;
    const nextMaxH = computeMaxHeightForFootprint({
      widthMeters: nextW,
      depthMeters: nextD,
      limits
    });
    const nextH = Math.min(nextMaxH.heightMeters, patch.heightMeters ?? activeHeight);
    onUpdateDraft?.(
      draft.id,
      {
        ...patch,
        heightMeters: nextH,
        zScale: Number((nextH / limits.defaultHeightMeters).toFixed(3))
      },
      options
    );
  };

  const triCount = Number(stagedModel.stats?.triangleCount || 0);
  const texCount = Number(stagedModel.stats?.textureCount || 0);
  const doneBlockedReason = hasOverlap
    ? 'Resolve land overlap before finishing.'
    : !landGeomValid
      ? (draft.errors || [])[0] || 'Land dimensions exceed platform limits.'
      : !modelFits
        ? fit?.message || 'Scale or center the model inside the land boundary first.'
        : '';

  const namingModalNode =
    phase === 'name' ? (
      <div
        className="modal-backdrop drop-finish-modal-backdrop"
        data-testid="drop-model-naming-modal"
        onClick={(e) => {
          if (e.target === e.currentTarget && !mintBusy) {
            onBackToAdjust?.();
          }
        }}
      >
        <div
          className="modal card drop-finish-modal"
          role="dialog"
          aria-modal="true"
          aria-labelledby="drop-finish-modal-title"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="drop-finish-header">
            <div>
              <div className="badge teal" style={{ marginBottom: 6 }}>
                <XeroIcon emoji="✨" size={13} /> Final Step — Name &amp; Mint
              </div>
              <h3 id="drop-finish-modal-title" style={{ margin: 0 }}>
                Name Your Land &amp; 3D Model
              </h3>
            </div>
            <button
              type="button"
              className="btn btn-ghost btn-xs modal-close-red-x"
              aria-label="Back to map adjustment"
              disabled={mintBusy}
              onClick={onBackToAdjust}
            >
              ❌
            </button>
          </div>

          <div className="drop-finish-summary mono" data-testid="drop-finish-summary">
            <div>
              <strong>Land:</strong>{' '}
              {formatDimensionTriple(activeWidth, activeDepth, activeHeight, unitSystem, {
                compact: true
              })}{' '}
              · {activeRotation}° ({formatArea(activeArea, unitSystem)})
            </div>
            <div>
              <strong>Model:</strong>{' '}
              {formatSculptureDimensionTriple(
                scaledDims.widthMeters,
                scaledDims.depthMeters,
                scaledDims.heightMeters,
                unitSystem
              )}{' '}
              · {formatScaleLabel(t.scale)} · .{String(stagedModel.format || 'glb').toUpperCase()} (
              {formatModelBytes(stagedModel.byteLength)})
            </div>
            <div>
              <strong>Coords:</strong> {Number(draft.centerLat).toFixed(5)},{' '}
              {Number(draft.centerLng).toFixed(5)}
              {triCount > 0 ? ` · ${triCount.toLocaleString()} tris` : ''}
            </div>
          </div>

          {alreadyMintedParcel?.parcelId && (
            <div className="drop-finish-recovery-note" role="status" data-testid="drop-finish-recovery-note">
              ✅ Land <strong>&ldquo;{alreadyMintedParcel.customName}&rdquo;</strong> is already
              minted (<code>{alreadyMintedParcel.parcelId}</code>). Click below to finish placing
              your 3D model onto it — no duplicate land will be created.
            </div>
          )}

          {mintError && (
            <div className="land-validation-errors" role="alert" data-testid="drop-finish-error">
              {mintError}
            </div>
          )}

          <form
            className="drop-finish-form"
            onSubmit={(e) => {
              e.preventDefault();
              if (canSubmitMint) onSubmitMint?.();
            }}
          >
            <label className="land-name-field" htmlFor="drop-finish-land-name-input">
              <span className="land-name-field-label">
                Land Name <em className="req-star">*</em>
              </span>
              <EmojiInput
                id="drop-finish-land-name-input"
                data-testid="drop-finish-land-name"
                type="text"
                maxLength={48}
                required
                autoFocus
                disabled={mintBusy || Boolean(alreadyMintedParcel?.parcelId)}
                placeholder="Enter a unique land name (e.g., Neon Plaza)"
                value={landNameRaw}
                onChange={(e) => onUpdateDraft?.(draft.id, { customName: e.target.value })}
              />
              <span
                className={`land-title-validation is-${landNameStatus.state}`}
                data-testid="drop-finish-land-name-status"
              >
                {landNameStatus.state === 'available' ? (
                  `✓ ${landNameStatus.message || 'Land name is available'}`
                ) : landNameStatus.state === 'checking' ? (
                  <SprayCanPendingLoader size={12} label="Checking name availability…" />
                ) : (
                  landNameStatus.message || 'Enter a unique land name (2–48 chars).'
                )}
              </span>
            </label>

            <label className="land-name-field" htmlFor="drop-finish-model-name-input">
              <span className="land-name-field-label">
                3D Model Name <em className="req-star">*</em>
              </span>
              <EmojiInput
                id="drop-finish-model-name-input"
                data-testid="drop-finish-model-name"
                type="text"
                maxLength={48}
                required
                disabled={mintBusy}
                placeholder="Name your 3D artwork (3–48 chars)"
                value={modelTitleRaw}
                onChange={(e) => onUpdateStagedMeta?.({ modelTitle: e.target.value })}
              />
              {!modelTitleCheck.ok ? (
                <span className="land-title-validation is-invalid">{modelTitleCheck.error}</span>
              ) : (
                <span className="land-title-validation is-available">✓ Valid model name</span>
              )}
            </label>

            <label className="land-name-field" htmlFor="drop-finish-desc-input">
              <span>Description (optional)</span>
              <EmojiInput
                id="drop-finish-desc-input"
                data-testid="drop-finish-description"
                type="text"
                maxLength={240}
                disabled={mintBusy}
                placeholder={`Auto: Validated .${String(stagedModel.format || 'glb').toUpperCase()} 3D model placed on "${landNameRaw.trim() || 'your land'}".`}
                value={descRaw}
                onChange={(e) => onUpdateStagedMeta?.({ description: e.target.value })}
              />
              {!descCheck.ok && (
                <span className="land-title-validation is-invalid">{descCheck.error}</span>
              )}
            </label>

            {!user?.id && (
              <div className="drop-finish-signin-box" data-testid="drop-finish-signin-box">
                <span>Sign in with Google to mint this land and place your 3D model (your layout stays saved).</span>
                <button
                  type="button"
                  className="btn btn-sm btn-primary"
                  onClick={onRequestSignIn}
                >
                  Sign in with Google
                </button>
              </div>
            )}

            <div className="drop-finish-actions">
              <button
                type="button"
                className="btn btn-outline"
                disabled={mintBusy}
                data-testid="drop-model-back-btn"
                onClick={onBackToAdjust}
              >
                ← Back to Adjust
              </button>
              <button
                type="submit"
                className="btn btn-primary"
                style={{ flex: 1 }}
                disabled={!canSubmitMint}
                data-testid="drop-model-mint-submit-btn"
              >
                {mintBusy ? (
                  <SprayCanPendingLoader
                    size={16}
                    label={mintStepLabel || 'Minting land & placing model…'}
                    testId="drop-mint-spray-loader"
                  />
                ) : alreadyMintedParcel?.parcelId ? (
                  'Retry Place Model on Land'
                ) : (
                  '🚀 Mint Land & Place Model'
                )}
              </button>
            </div>
          </form>
        </div>
      </div>
    ) : null;

  const portalRoot = getOverlayPortalRoot();

  return (
    <>
      <section
        className="desktop-model-drop-panel"
        data-testid="desktop-model-drop-panel"
        aria-label="Adjust dropped 3D model and land boundary"
      >
        <input
          ref={replaceInputRef}
          type="file"
          accept={MODEL_FILE_ACCEPT_ATTR}
          style={{ display: 'none' }}
          onChange={(e) => {
            const files = Array.from(e.target.files || []);
            if (files.length > 0) {
              onReplaceFile?.(files);
            }
            e.target.value = '';
          }}
        />

        <div className="drop-panel-header">
          <div className="drop-panel-header-main">
            <div className="drop-panel-badges">
              <span className="badge teal">
                <XeroIcon emoji="🧊" size={12} /> .{String(stagedModel.format || '3D').toUpperCase()}
              </span>
              <span className={`badge ${canClickDone ? 'badge-cyan' : 'badge-error'}`}>
                {hasOverlap ? 'Overlap' : !modelFits ? 'Outside Box' : !landGeomValid ? 'Limit' : '✓ Ready'}
              </span>
            </div>
            <strong className="drop-panel-filename" title={stagedModel.fileName}>
              {stagedModel.fileName}
            </strong>
            <span className="drop-panel-stats mono">
              {formatModelBytes(stagedModel.byteLength)}
              {triCount > 0 ? ` · ${triCount.toLocaleString()} tris` : ''}
              {texCount > 0 ? ` · ${texCount} tex` : ''}
              {stagedModel.stats?.hasDraco ? ' · Draco' : ''}
              {stagedModel.stats?.hasMeshopt ? ' · Meshopt' : ''}
            </span>
          </div>
          <div className="drop-panel-header-actions">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              title="Swap 3D model file"
              disabled={mintBusy}
              onClick={() => replaceInputRef.current?.click()}
            >
              Swap
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-label="Cancel model drop"
              title="Cancel & remove draft"
              disabled={mintBusy}
              data-testid="drop-model-cancel-x"
              onClick={onCancel}
            >
              ✕
            </button>
          </div>
        </div>

        {/* Live Validation Checklist */}
        <div className="drop-validation-strip" data-testid="drop-validation-strip">
          <span className="drop-val-chip is-ok">✓ Format</span>
          <span className="drop-val-chip is-ok">✓ ≤ 4 MB</span>
          <span className="drop-val-chip is-ok">✓ Mesh Bounds</span>
          <span className={`drop-val-chip ${modelFits ? 'is-ok' : 'is-bad'}`}>
            {modelFits ? '✓ Inside Land' : '✕ Outside Land'}
          </span>
          <span className={`drop-val-chip ${!hasOverlap && landGeomValid ? 'is-ok' : 'is-bad'}`}>
            {hasOverlap ? '✕ Land Overlap' : landGeomValid ? '✓ Clear Spot' : '✕ Land Limit'}
          </span>
        </div>

        {/* Helpful non-blocking notes */}
        {(stagedModel.notice ||
          (stagedModel.warnings && stagedModel.warnings.length > 0) ||
          stagedModel.initialScaleClampedToMax) && (
          <div className="drop-panel-notices">
            {stagedModel.initialScaleClampedToMax && (
              <div>
                ℹ️ Model is very small natively — clamped to maximum {MAX_ARTWORK_SCALE}× scale
                (shrink land with <strong>Tight Fit</strong> if desired).
              </div>
            )}
            {stagedModel.notice && <div>ℹ️ {stagedModel.notice}</div>}
            {(stagedModel.warnings || []).map((w) => (
              <div key={w}>⚠️ {w}</div>
            ))}
          </div>
        )}

        {/* Overlap Recovery Alert */}
        {hasOverlap && (
          <div className="land-validation-errors" role="alert" data-testid="drop-overlap-alert">
            <div>
              <strong>Overlaps an existing land.</strong> Drag the box center on the map, move to an
              open spot, or shrink to fit the gap.
            </div>
            <div className="land-nudge-row" style={{ marginTop: 6 }}>
              {onMoveToOpenSpot && (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="drop-move-open-spot-btn"
                  onClick={onMoveToOpenSpot}
                >
                  📍 Move to Open Spot
                </button>
              )}
              {onShrinkLandToClear && (
                <button
                  type="button"
                  className="btn btn-xs btn-outline"
                  data-testid="drop-shrink-clear-btn"
                  onClick={onShrinkLandToClear}
                >
                  📐 Shrink Land to Clear
                </button>
              )}
            </div>
          </div>
        )}

        {/* Model-Outside-Boundary Recovery Alert */}
        {!modelFits && (
          <div className="land-validation-errors" role="alert" data-testid="drop-fit-alert">
            <div>
              {fit?.message || 'Model extends outside the land boundary.'}{' '}
              {maxSafeScale >= MIN_ARTWORK_SCALE
                ? `(Max safe scale here: ${formatScaleLabel(maxSafeScale)})`
                : ''}
            </div>
            <div className="land-nudge-row" style={{ marginTop: 6 }}>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                data-testid="drop-auto-fit-inside-btn"
                onClick={applyFitInsideCurrentLand}
              >
                ✨ Auto-Fit Model Inside
              </button>
              <button
                type="button"
                className="btn btn-xs btn-outline"
                onClick={() => {
                  const tight = computeTightLandForModel({
                    bbox: stagedModel.bbox,
                    modelTransform: t,
                    paddingMultiplier: 1.25,
                    limits
                  });
                  if (tight) {
                    handleLandResize(tight, { discrete: true, label: 'Expand land to fit model' });
                    onUpdateModelTransform?.({ dx: 0, dz: 0 });
                  }
                }}
              >
                📦 Expand Land to Fit
              </button>
            </div>
          </div>
        )}

        {!landGeomValid && (draft.errors || []).length > 0 && (
          <div className="land-validation-errors" role="alert">
            {draft.errors.map((err) => (
              <div key={err}>{err}</div>
            ))}
          </div>
        )}

        {/* UNIFIED MODEL CONTROLS */}
        <div className="drop-control-group" data-testid="drop-model-controls">
          <div className="drop-control-group-head">
            <span>🧊 Model Placement</span>
            <span className="mono">
              {formatSculptureDimensionTriple(
                scaledDims.widthMeters,
                scaledDims.depthMeters,
                scaledDims.heightMeters,
                unitSystem
              )}
            </span>
          </div>

          <div className="land-slider-row">
            <div className="land-slider-label">
              <span>
                Scale
                <InfoTip title="Model Auto-Scale">
                  Dropped models auto-scale to <strong>50% of max land size</strong> (
                  {formatDimensionTriple(
                    maxSquareLand.widthMeters,
                    maxSquareLand.depthMeters,
                    maxSquareLand.heightMeters,
                    unitSystem,
                    { compact: true }
                  )}
                  ). Adjust freely within {MIN_ARTWORK_SCALE}×–{MAX_ARTWORK_SCALE}×.
                </InfoTip>
              </span>
              <strong className="mono">{formatScaleLabel(t.scale)}</strong>
            </div>
            <input
              type="range"
              aria-label="Model scale"
              data-testid="drop-model-scale-slider"
              min={0}
              max={1000}
              step={1}
              value={scaleToSlider(t.scale, sliderMinScale, sliderMaxScale)}
              onChange={(e) =>
                onUpdateModelTransform?.({
                  scale: sliderToScale(e.target.value, sliderMinScale, sliderMaxScale)
                })
              }
            />
            <div className="land-nudge-row">
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() =>
                  applyFractionScale(
                    { widthMeters: activeWidth, depthMeters: activeDepth, heightMeters: activeHeight },
                    0.25
                  )
                }
              >
                25%
              </button>
              <button
                type="button"
                className="btn btn-outline btn-xs"
                data-testid="drop-scale-50-max-btn"
                title="50% of max square land size"
                onClick={() => applyFractionScale(maxSquareLand, AUTO_SCALE_MAX_LAND_FRACTION)}
              >
                50% Max
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                data-testid="drop-scale-50-land-btn"
                title="50% of current draft land box"
                onClick={() =>
                  applyFractionScale(
                    { widthMeters: activeWidth, depthMeters: activeDepth, heightMeters: activeHeight },
                    0.5
                  )
                }
              >
                50% Land
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() =>
                  applyFractionScale(
                    { widthMeters: activeWidth, depthMeters: activeDepth, heightMeters: activeHeight },
                    0.75
                  )
                }
              >
                75%
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={applyFitInsideCurrentLand}
              >
                Max Fit
              </button>
            </div>
          </div>

          <div className="drop-xy-grid">
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Offset X ({unitSuffix})</span>
                <strong className="mono">
                  {formatShortLength(t.dx || 0, unitSystem, { decimals: 1, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Model X offset"
                data-testid="drop-model-dx-slider"
                min={-halfW}
                max={halfW}
                step={0.1}
                value={clampNum(t.dx, -halfW, halfW, 0)}
                onChange={(e) => onUpdateModelTransform?.({ dx: Number(e.target.value) })}
              />
            </div>
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Offset Z ({unitSuffix})</span>
                <strong className="mono">
                  {formatShortLength(t.dz || 0, unitSystem, { decimals: 1, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Model Z offset"
                data-testid="drop-model-dz-slider"
                min={-halfD}
                max={halfD}
                step={0.1}
                value={clampNum(t.dz, -halfD, halfD, 0)}
                onChange={(e) => onUpdateModelTransform?.({ dz: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="drop-xy-grid">
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Height Y ({unitSuffix})</span>
                <strong className="mono">
                  {formatShortLength(t.dy || 0, unitSystem, { decimals: 1, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Model elevation Y"
                data-testid="drop-model-dy-slider"
                min={0}
                max={Math.max(0.5, maxElevationY)}
                step={0.1}
                value={clampNum(t.dy, 0, Math.max(0.5, maxElevationY), 0)}
                onChange={(e) => onUpdateModelTransform?.({ dy: Number(e.target.value) })}
              />
            </div>
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Spin Yaw (°)</span>
                <strong className="mono">{Math.round(t.yaw || 0)}°</strong>
              </div>
              <input
                type="range"
                aria-label="Model yaw rotation"
                data-testid="drop-model-yaw-slider"
                min={-180}
                max={180}
                step={1}
                value={clampNum(t.yaw, -180, 180, 0)}
                onChange={(e) => onUpdateModelTransform?.({ yaw: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="land-nudge-row">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => onUpdateModelTransform?.({ dx: 0, dz: 0 })}
            >
              Center X/Z
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => onUpdateModelTransform?.({ dy: 0 })}
            >
              Ground Y
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() =>
                onUpdateModelTransform?.({
                  yaw: ((((Number(t.yaw || 0) + 90) + 180) % 360) + 360) % 360 - 180
                })
              }
            >
              +90°
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              aria-expanded={showTilt}
              onClick={() => setShowTilt((cur) => !cur)}
            >
              {showTilt ? 'Hide Tilt ▴' : 'Tilt ▾'}
            </button>
          </div>

          {showTilt && (
            <div className="drop-xy-grid" style={{ marginTop: 4 }}>
              <div className="land-slider-row">
                <div className="land-slider-label">
                  <span>Pitch (°)</span>
                  <strong className="mono">{Math.round(t.pitch || 0)}°</strong>
                </div>
                <input
                  type="range"
                  aria-label="Model pitch tilt"
                  min={-180}
                  max={180}
                  step={1}
                  value={clampNum(t.pitch, -180, 180, 0)}
                  onChange={(e) => onUpdateModelTransform?.({ pitch: Number(e.target.value) })}
                />
              </div>
              <div className="land-slider-row">
                <div className="land-slider-label">
                  <span>Roll (°)</span>
                  <strong className="mono">{Math.round(t.roll || 0)}°</strong>
                </div>
                <input
                  type="range"
                  aria-label="Model roll tilt"
                  min={-180}
                  max={180}
                  step={1}
                  value={clampNum(t.roll, -180, 180, 0)}
                  onChange={(e) => onUpdateModelTransform?.({ roll: Number(e.target.value) })}
                />
              </div>
            </div>
          )}
        </div>

        {/* UNIFIED LAND BOUNDARY CONTROLS */}
        <div className="drop-control-group" data-testid="drop-land-controls">
          <div className="drop-control-group-head">
            <span>📐 Land Boundary</span>
            <span className="mono">
              {formatDimensionTriple(activeWidth, activeDepth, activeHeight, unitSystem, {
                compact: true
              })}{' '}
              ({areaPct}%)
            </span>
          </div>
          <p className="drop-map-drag-hint">
            Drag the 3D box directly on the map to move, stretch, rotate, or raise height — or tune
            below:
          </p>

          <div className="drop-xy-grid">
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Width ({unitSuffix})</span>
                <strong className="mono">
                  {formatShortLength(activeWidth, unitSystem, { decimals: 0, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Land width"
                data-testid="drop-land-width-slider"
                min={limits.minWidthMeters}
                max={limits.maxWidthMeters}
                step={1}
                value={activeWidth}
                onChange={(e) => handleLandResize({ widthMeters: Number(e.target.value) })}
              />
            </div>
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Depth ({unitSuffix})</span>
                <strong className="mono">
                  {formatShortLength(activeDepth, unitSystem, { decimals: 0, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Land depth"
                data-testid="drop-land-depth-slider"
                min={limits.minDepthMeters}
                max={limits.maxDepthMeters}
                step={1}
                value={activeDepth}
                onChange={(e) => handleLandResize({ depthMeters: Number(e.target.value) })}
              />
            </div>
          </div>

          <div className="drop-xy-grid">
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Height Z ({volPct}% vol)</span>
                <strong className="mono">
                  {formatShortLength(activeHeight, unitSystem, { decimals: 0, compact: true })}
                </strong>
              </div>
              <input
                type="range"
                aria-label="Land height"
                data-testid="drop-land-height-slider"
                min={limits.minHeightMeters}
                max={Math.max(limits.minHeightMeters, Math.floor(maxHeightInfo.heightMeters))}
                step={1}
                value={activeHeight}
                onChange={(e) => handleLandResize({ heightMeters: Number(e.target.value) })}
              />
            </div>
            <div className="land-slider-row">
              <div className="land-slider-label">
                <span>Land Angle (°)</span>
                <strong className="mono">{activeRotation}°</strong>
              </div>
              <input
                type="range"
                aria-label="Land rotation angle"
                data-testid="drop-land-rotation-slider"
                min={limits.rotationMinDeg}
                max={limits.rotationMaxDeg}
                step={1}
                value={activeRotation}
                onChange={(e) =>
                  onUpdateDraft?.(draft.id, { rotationDeg: Number(e.target.value) })
                }
              />
            </div>
          </div>

          <div className="land-nudge-row">
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() =>
                handleLandResize(
                  {
                    widthMeters: maxSquareLand.widthMeters,
                    depthMeters: maxSquareLand.depthMeters,
                    heightMeters: maxSquareLand.heightMeters
                  },
                  { discrete: true, label: 'Max square land' }
                )
              }
            >
              Max Land ({formatArea(maxSquareLand.footprintAreaSqM, unitSystem)})
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              data-testid="drop-land-tight-fit-btn"
              onClick={() => {
                const tight = computeTightLandForModel({
                  bbox: stagedModel.bbox,
                  modelTransform: t,
                  paddingMultiplier: 2,
                  limits
                });
                if (tight) {
                  handleLandResize(tight, { discrete: true, label: 'Tight fit land' });
                  onUpdateModelTransform?.({ dx: 0, dz: 0 });
                }
              }}
            >
              Tight Fit (2× Model)
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() =>
                onUpdateDraft?.(
                  draft.id,
                  { rotationDeg: normalizeRotationDeg(cameraBearingDeg) },
                  { discrete: true, label: 'Match map angle' }
                )
              }
            >
              Match Angle
            </button>
          </div>

          <label className="drop-keep-fit-toggle">
            <input
              type="checkbox"
              checked={Boolean(keepFittedOnLandResize)}
              onChange={(e) => onToggleKeepFitted?.(e.target.checked)}
            />
            <span>Auto-fit model inside when shrinking land</span>
          </label>
          <div className="drop-land-vol-meta mono">
            {formatArea(activeArea, unitSystem)} · {formatVolume(activeVol, unitSystem)} ·{' '}
            {Number(draft.centerLat).toFixed(5)}, {Number(draft.centerLng).toFixed(5)}
          </div>
        </div>

        {/* Footer Actions: Cancel + Done -> Naming Step */}
        <div className="drop-panel-footer">
          <button
            type="button"
            className="btn btn-sm btn-ghost"
            disabled={mintBusy}
            data-testid="drop-model-cancel-btn"
            onClick={onCancel}
          >
            Cancel
          </button>
          <button
            type="button"
            className="btn btn-sm btn-primary"
            style={{ flex: 1 }}
            disabled={!canClickDone}
            title={doneBlockedReason || 'Continue to name and mint your land + 3D model'}
            data-testid="drop-model-done-btn"
            onClick={onDoneToNaming}
          >
            Done — Name &amp; Finish →
          </button>
        </div>
        {!canClickDone && doneBlockedReason && (
          <div className="drop-done-hint">{doneBlockedReason}</div>
        )}
      </section>

      {namingModalNode && (portalRoot ? createPortal(namingModalNode, portalRoot) : namingModalNode)}
    </>
  );
}
