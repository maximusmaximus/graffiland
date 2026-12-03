import React, { useEffect, useRef, useState } from 'react';

export const ON_LAND_MODEL_ARROW_DEFAULT_MS = 6500;

function SideArrowChevron({ side = 'right' }) {
  const rotation = side === 'left' ? 180 : 0;
  return (
    <svg
      className="ar-on-land-arrow-svg"
      viewBox="0 0 20 20"
      width="18"
      height="18"
      aria-hidden="true"
      style={{ transform: `rotate(${rotation}deg)` }}
    >
      <path
        d="M7 4 L13.5 10 L7 16"
        fill="none"
        stroke="currentColor"
        strokeWidth="2.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Temporary side-edge directional arrow shown ONLY when the user is physically on a land
 * that contains 3D models/artworks and is NOT currently facing any of them.
 *
 * - Immediately hides as soon as any model enters view (`facingAnyModel === true`).
 * - Automatically fades away after `visibleDurationMs` (~6.5s) so it never clutters the view,
 *   and re-arms cleanly if the user looks at a model and later pans away again.
 */
export default function AROnLandModelArrow({
  modelCue = null,
  landName = '',
  visibleDurationMs = ON_LAND_MODEL_ARROW_DEFAULT_MS,
  onDismiss = null
}) {
  const [expired, setExpired] = useState(false);
  const [dismissed, setDismissed] = useState(false);
  const timerRef = useRef(null);

  const shouldOffer = Boolean(
    modelCue?.hasModels && !modelCue?.facingAnyModel && modelCue?.cue?.side
  );
  const cueParcelId = String(modelCue?.parcelId || '');
  const facingAnyModel = Boolean(modelCue?.facingAnyModel);

  // Reset expiry & manual dismiss whenever the user faces a model, leaves the land, or switches lands
  useEffect(() => {
    if (!shouldOffer) {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
      setExpired(false);
      setDismissed(false);
    }
  }, [shouldOffer, facingAnyModel, cueParcelId]);

  // Temporary auto-hide countdown while actively displayed
  useEffect(() => {
    if (!shouldOffer || expired || dismissed) return undefined;
    const ms = Math.max(100, Number(visibleDurationMs) || ON_LAND_MODEL_ARROW_DEFAULT_MS);
    timerRef.current = setTimeout(() => {
      timerRef.current = null;
      setExpired(true);
    }, ms);
    return () => {
      if (timerRef.current) {
        clearTimeout(timerRef.current);
        timerRef.current = null;
      }
    };
  }, [shouldOffer, expired, dismissed, cueParcelId, visibleDurationMs]);

  if (!shouldOffer || expired || dismissed) return null;

  const { side, title, modelCount, turnDegrees } = modelCue.cue;
  const isLeft = side === 'left';
  const countLabel =
    Number(modelCount) > 1
      ? `${modelCount} artworks`
      : title && title.length <= 18
      ? title
      : landName
      ? `${landName} art`
      : 'Artwork';
  const directionText = isLeft ? 'Turn left' : 'Turn right';
  const chevrons = isLeft ? [1, 0] : [0, 1];

  return (
    <button
      type="button"
      className={`ar-on-land-model-arrow hud-interactive is-side-${side}`}
      data-testid="ar-on-land-model-arrow"
      data-side={side}
      data-model-count={String(modelCount || 1)}
      data-turn-deg={String(turnDegrees || 0)}
      aria-label={`${directionText} to see ${countLabel}`}
      onClick={(e) => {
        e.stopPropagation();
        setDismissed(true);
        onDismiss?.();
      }}
    >
      {isLeft && (
        <span className="ar-on-land-arrow-chevrons" aria-hidden="true">
          {chevrons.map((delayIdx, idx) => (
            <span
              key={idx}
              className="ar-on-land-arrow-step"
              style={{ animationDelay: `${delayIdx * 0.18}s` }}
            >
              <SideArrowChevron side="left" />
            </span>
          ))}
        </span>
      )}
      <span className="ar-on-land-arrow-copy">
        <span className="ar-on-land-arrow-title">{countLabel}</span>
        <span className="ar-on-land-arrow-sub">{directionText}</span>
      </span>
      {!isLeft && (
        <span className="ar-on-land-arrow-chevrons" aria-hidden="true">
          {chevrons.map((delayIdx, idx) => (
            <span
              key={idx}
              className="ar-on-land-arrow-step"
              style={{ animationDelay: `${delayIdx * 0.18}s` }}
            >
              <SideArrowChevron side="right" />
            </span>
          ))}
        </span>
      )}
    </button>
  );
}
