import React from 'react';
import { AR_MAX_VISIBLE_DISTANCE_METERS } from '../../../../shared/constants.mjs';
import { formatDistanceMeters, resolveLandCoords } from '../../utils/landMapHelpers.js';
import { useMeasurementUnits } from '../../utils/measurementUnits.js';

function ChevronSvg({ direction = 'right' }) {
  const rotation =
    direction === 'left'
      ? 180
      : direction === 'top'
      ? -90
      : direction === 'bottom'
      ? 90
      : 0;
  return (
    <svg
      className="ar-guide-chevron-svg"
      viewBox="0 0 24 24"
      width="26"
      height="26"
      aria-hidden="true"
      style={{ transform: `rotate(${rotation}deg)` }}
    >
      <path
        d="M8.5 4.5 L16.5 12 L8.5 19.5"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function DashedArrowSvg({ direction = 'right' }) {
  const rotation =
    direction === 'left'
      ? 180
      : direction === 'top'
      ? -90
      : direction === 'bottom'
      ? 90
      : 0;
  return (
    <svg
      className="ar-guide-dashed-arrow-svg"
      viewBox="0 0 36 24"
      width="34"
      height="24"
      aria-hidden="true"
      style={{ transform: `rotate(${rotation}deg)` }}
    >
      <line
        x1="2"
        y1="12"
        x2="24"
        y2="12"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeDasharray="5 4"
      />
      <path
        d="M19 5 L28 12 L19 19"
        fill="none"
        stroke="currentColor"
        strokeWidth="3.2"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeDasharray="4 2.5"
      />
    </svg>
  );
}

/**
 * Live AR directional guidance & proximity-sharpness HUD overlay for a selected nearby land.
 * - Off-screen: shows blinking cascading directional chevron arrows (or dashed return arrows
 *   when `variant === 'return-dashed'`) on the exact screen edge guiding the user back to the land.
 * - In-view: hides off-screen arrows and shows clear loading status + live sharpness readout
 *   (or forward dashed walk arrows in `return-dashed` mode).
 */
export default function ARLandGuidanceOverlay({
  land,
  guidance,
  loadState = null,
  hasBottomInspector = true,
  variant = 'default',
  onPlaceOutsideInstead = null,
  trackingInterference = null,
  vehicleArMode = false,
  showWebXrPrompt = false,
  webxrPromptLabel = '',
  webxrPromptReason = '',
  webxrStarting = false,
  onStartWebXr = null,
  onDismissWebXrPrompt = null
}) {
  const { unitSystem } = useMeasurementUnits(null, resolveLandCoords(land));
  if (!land) return null;

  const isReturnDashed = variant === 'return-dashed';
  const interferenceActive = Boolean(trackingInterference?.active);
  const interferenceKind = String(trackingInterference?.kind || 'signal');
  const interferenceLabel = String(trackingInterference?.label || 'Signal interference');
  const canShowWebXrCta = Boolean(
    showWebXrPrompt &&
      !vehicleArMode &&
      typeof onStartWebXr === 'function'
  );
  const isIndoorWebXrOnly = Boolean(!interferenceActive && canShowWebXrCta);
  const interferenceBadge =
    interferenceActive || canShowWebXrCta ? (
      <div className="ar-interference-hold-wrap">
        {interferenceActive ? (
          <div
            className="ar-interference-hold-badge"
            data-testid="ar-interference-hold-badge"
            data-interference-kind={interferenceKind}
            role="status"
          >
            <span className="ar-interference-hold-dot" aria-hidden="true" />
            <span className="ar-interference-hold-text">Holding steady · {interferenceLabel}</span>
          </div>
        ) : (
          isIndoorWebXrOnly && (
            <div
              className="ar-interference-hold-badge"
              data-testid="ar-indoor-webxr-badge"
              data-webxr-prompt-reason={webxrPromptReason || 'indoor_coarse_gps'}
              role="status"
            >
              <span className="ar-interference-hold-dot" aria-hidden="true" />
              <span className="ar-interference-hold-text">
                {webxrPromptLabel || 'Indoor GPS · Switch to 6-DoF'}
              </span>
            </div>
          )
        )}
        {canShowWebXrCta && (
          <div
            className="ar-interference-webxr-row hud-interactive"
            data-testid="ar-interference-webxr-prompt"
            data-webxr-prompt-reason={webxrPromptReason || 'interference'}
          >
            <button
              type="button"
              className="ar-interference-webxr-btn"
              data-testid="ar-interference-webxr-btn"
              disabled={webxrStarting}
              onClick={(e) => {
                e.stopPropagation();
                onStartWebXr();
              }}
            >
              {webxrStarting ? 'Starting 6-DoF…' : '⚡ Lock 6-DoF ARCore'}
            </button>
            {typeof onDismissWebXrPrompt === 'function' && (
              <button
                type="button"
                className="ar-interference-webxr-dismiss"
                data-testid="ar-interference-webxr-dismiss"
                aria-label="Dismiss 6-DoF ARCore prompt"
                onClick={(e) => {
                  e.stopPropagation();
                  onDismissWebXrPrompt();
                }}
              >
                ✕
              </button>
            )}
          </div>
        )}
      </div>
    ) : null;

  // Never direct the user to a land they are already physically standing inside!
  if (land.isInside || guidance?.isInside) return null;

  if (land.outOfArRange && !isReturnDashed && !vehicleArMode) {
    const outName = land.displayName || 'Land';
    const outDist = Number.isFinite(Number(land.edgeDistanceMeters ?? land.distanceMeters))
      ? formatDistanceMeters(land.edgeDistanceMeters ?? land.distanceMeters, unitSystem)
      : land.distanceLabel || '';
    return (
      <div
        className={`ar-guidance-stage ${hasBottomInspector ? 'has-inspector' : ''}`}
        data-testid="ar-land-out-of-range-overlay"
        data-out-of-range="true"
        aria-live="polite"
      >
        <div className="ar-in-view-pill is-tier-distant" data-testid="ar-land-out-of-range-badge">
          <div className="ar-in-view-head">
            <span className="ar-in-view-dot" aria-hidden="true" />
            <span className="ar-in-view-title">{outName}</span>
            {outDist && <span className="ar-in-view-dist mono">{outDist}</span>}
          </div>
          <div className="ar-sharpness-label mono" style={{ marginTop: 4 }}>
            Walk within {formatDistanceMeters(AR_MAX_VISIBLE_DISTANCE_METERS, unitSystem)} to view in
            AR camera
          </div>
        </div>
      </div>
    );
  }

  if (!guidance) return null;

  const displayName = guidance.displayName || land.displayName || 'Nearby Land';
  const distText = land.isInside
    ? 'Inside'
    : Number.isFinite(Number(guidance.distanceMeters))
    ? formatDistanceMeters(guidance.distanceMeters, unitSystem)
    : land.distanceLabel || 'Nearby';

  const isLoading =
    loadState &&
    loadState.parcelId === land.parcelId &&
    loadState.status === 'loading';

  const edge = guidance.edge || 'right';
  const isVerticalEdge = edge === 'top' || edge === 'bottom';
  const chevrons = [0, 1, 2];

  // For left/top, reverse visual wave order so the blink travels outward toward the edge
  const orderedChevrons = edge === 'left' || edge === 'top' ? [2, 1, 0] : chevrons;

  const sharpnessPct = Number.isFinite(Number(guidance.sharpnessPct))
    ? guidance.sharpnessPct
    : 100;
  const tier = guidance.tier || 'sharp';
  const tierLabel = guidance.tierLabel || 'Sharp';

  const ArrowIcon = isReturnDashed ? DashedArrowSvg : ChevronSvg;

  return (
    <div
      className={`ar-guidance-stage ${hasBottomInspector ? 'has-inspector' : ''} ${
        isReturnDashed ? 'is-return-dashed' : ''
      }`.trim()}
      data-testid={isReturnDashed ? 'ar-return-land-guidance-overlay' : 'ar-land-guidance-overlay'}
      data-in-view={guidance.inView ? 'true' : 'false'}
      data-edge={edge}
      data-arrow-style={isReturnDashed ? 'dashed' : 'chevron'}
      aria-live="polite"
    >
      {!guidance.inView ? (
        <div
          className={`ar-guide-beacon is-edge-${edge} ${isReturnDashed ? 'is-return-dashed' : ''}`.trim()}
          data-testid={isReturnDashed ? 'ar-return-dashed-arrows' : 'ar-land-guide-arrows'}
          data-direction={edge}
          data-arrow-style={isReturnDashed ? 'dashed' : 'chevron'}
          data-angle-deg={guidance.angleDeg}
        >
          {(edge === 'left' || edge === 'top') && (
            <div
              className={`ar-guide-chevrons ${isVerticalEdge ? 'is-vertical' : 'is-horizontal'}`}
              aria-hidden="true"
            >
              {orderedChevrons.map((delayIdx, i) => (
                <span
                  key={i}
                  className="ar-guide-chevron-step"
                  style={{ animationDelay: `${delayIdx * 0.16}s` }}
                >
                  <ArrowIcon direction={edge} />
                </span>
              ))}
            </div>
          )}

          <div className="ar-guide-pill" data-testid="ar-land-guide-pill">
            <div className="ar-guide-pill-top">
              <span className="ar-guide-pill-title-wrap">
                <span
                  className={`ar-guide-live-dot ${land.isInside ? 'is-inside' : ''}`}
                  aria-hidden="true"
                />
                <span className="ar-guide-land-name">
                  {isReturnDashed ? `Back to ${displayName}` : displayName}
                </span>
              </span>
              <span className={`ar-guide-land-dist mono ${land.isInside ? 'is-inside' : ''}`}>
                {distText}
              </span>
            </div>
            <div className="ar-guide-pill-cue">
              <span className="ar-guide-instruction">{guidance.instruction}</span>
              {Number(guidance.turnDegrees || 0) > 0 && (
                <span className="mono ar-guide-angle">{guidance.turnDegrees}°</span>
              )}
            </div>
            {interferenceBadge}
            {isReturnDashed && typeof onPlaceOutsideInstead === 'function' && (
              <button
                type="button"
                className="ar-return-place-outside-btn hud-interactive"
                data-testid="ar-return-place-outside-btn"
                onClick={onPlaceOutsideInstead}
              >
                Place Outside Instead
              </button>
            )}
          </div>

          {(edge === 'right' || edge === 'bottom') && (
            <div
              className={`ar-guide-chevrons ${isVerticalEdge ? 'is-vertical' : 'is-horizontal'}`}
              aria-hidden="true"
            >
              {orderedChevrons.map((delayIdx, i) => (
                <span
                  key={i}
                  className="ar-guide-chevron-step"
                  style={{ animationDelay: `${delayIdx * 0.16}s` }}
                >
                  <ArrowIcon direction={edge} />
                </span>
              ))}
            </div>
          )}
        </div>
      ) : isReturnDashed ? (
        <div
          className="ar-guide-beacon is-edge-top is-return-dashed is-forward-walk"
          data-testid="ar-return-dashed-arrows"
          data-direction="top"
          data-arrow-style="dashed"
        >
          <div className="ar-guide-chevrons is-vertical" aria-hidden="true">
            {[2, 1, 0].map((delayIdx, i) => (
              <span
                key={i}
                className="ar-guide-chevron-step"
                style={{ animationDelay: `${delayIdx * 0.16}s` }}
              >
                <DashedArrowSvg direction="top" />
              </span>
            ))}
          </div>
          <div className="ar-guide-pill" data-testid="ar-land-guide-pill">
            <div className="ar-guide-pill-top">
              <span className="ar-guide-pill-title-wrap">
                <span className="ar-guide-live-dot" aria-hidden="true" />
                <span className="ar-guide-land-name">Back to {displayName}</span>
              </span>
              <span className="ar-guide-land-dist mono">{distText}</span>
            </div>
            <div className="ar-guide-pill-cue">
              <span className="ar-guide-instruction">
                Walk forward into {displayName}
              </span>
            </div>
            {interferenceBadge}
            {typeof onPlaceOutsideInstead === 'function' && (
              <button
                type="button"
                className="ar-return-place-outside-btn hud-interactive"
                data-testid="ar-return-place-outside-btn"
                onClick={onPlaceOutsideInstead}
              >
                Place Outside Instead
              </button>
            )}
          </div>
        </div>
      ) : (
        <div
          className={`ar-in-view-pill is-tier-${tier} ${isLoading ? 'is-loading' : ''}`}
          data-testid="ar-land-in-view-badge"
          data-sharpness-pct={sharpnessPct}
          data-sharpness-tier={tier}
        >
          <div className="ar-in-view-head">
            <span className="ar-in-view-dot" aria-hidden="true" />
            <span className="ar-in-view-title">
              {isLoading ? `Loading ${displayName}…` : displayName}
            </span>
            <span className="ar-in-view-dist mono">{distText}</span>
          </div>
          <div className="ar-in-view-sharpness" data-testid="ar-land-sharpness-meter">
            <span className="ar-sharpness-track" aria-hidden="true">
              <span
                className="ar-sharpness-fill"
                style={{ width: `${Math.max(12, Math.min(100, sharpnessPct))}%` }}
              />
            </span>
            <span className="ar-sharpness-label mono">
              {isLoading
                ? 'Hydrating 3D…'
                : vehicleArMode
                ? '✨ HD · Live Vehicle AR'
                : tier === 'ultra'
                ? '✨ Ultra-Sharp'
                : `${tierLabel} ${sharpnessPct}% · Move closer`}
            </span>
          </div>
          {interferenceBadge}
        </div>
      )}
    </div>
  );
}
