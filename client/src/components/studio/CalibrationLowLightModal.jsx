import React, { useEffect, useRef } from 'react';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Shown when night view / low light is detected before AR calibration.
 * Dismisses the mapping view, tells the user they can only place 3D objects on existing lands
 * (and cannot make art as a new land until daytime), and offers the 2D Map showing available
 * lands as the primary button (while click-off / close / Escape also route to the 2D Map).
 */
export default function CalibrationLowLightModal({
  onGoToNearbyLands,
  onRetryCalibration = null,
  activeLand = null,
  onPlaceOnActiveLand = null
}) {
  const startedInsideCardRef = useRef(false);

  useEffect(() => {
    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        onGoToNearbyLands?.();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [onGoToNearbyLands]);

  const activeLandLabel =
    activeLand?.displayName || activeLand?.customName || activeLand?.parcelId || '';

  return (
    <div
      className="modal-backdrop calibration-low-light-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Night view detected before calibration"
      data-testid="calibration-low-light-modal"
      onPointerDown={(e) => {
        startedInsideCardRef.current = e.target !== e.currentTarget;
      }}
      onClick={(e) => {
        const startedInside = startedInsideCardRef.current;
        startedInsideCardRef.current = false;
        if (e.target === e.currentTarget && !startedInside) {
          onGoToNearbyLands?.();
        }
      }}
    >
      <div
        className="modal-card calibration-low-light-card"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="calibration-low-light-header">
          <div className="calibration-low-light-title-row">
            <span className="calibration-low-light-icon" aria-hidden="true">
              <XeroIcon emoji="🌙" size={20} />
            </span>
            <h2 className="modal-title" style={{ margin: 0, fontSize: 17 }}>
              Night View Detected
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-xs"
            data-testid="low-light-close-btn"
            aria-label="Close and open 2D map of available lands"
            onClick={() => onGoToNearbyLands?.()}
          >
            <XeroIcon emoji="✕" size={13} />
          </button>
        </div>

        <p className="calibration-low-light-body">
          Night view is detected — your camera is too dark to calibrate right now. You can only
          place objects on existing lands, and cannot make art as a new land until daytime.
        </p>

        <p className="calibration-low-light-highlight" data-testid="low-light-well-lit-note">
          <XeroIcon emoji="💡" size={15} />
          <span>
            Pick an existing land on the 2D map to place 3D objects now, or try again during daytime
            when the scene is well lit to make art in a new land.
          </span>
        </p>

        <div className="calibration-low-light-actions">
          {activeLand && onPlaceOnActiveLand && (
            <button
              type="button"
              className="btn btn-primary"
              data-testid="low-light-place-on-land-btn"
              onClick={() => onPlaceOnActiveLand(activeLand)}
            >
              <XeroIcon emoji="🧊" size={14} /> Place Model on {activeLandLabel}
            </button>
          )}
          <button
            type="button"
            className={`btn ${activeLand && onPlaceOnActiveLand ? '' : 'btn-primary'}`.trim()}
            data-testid="low-light-nearby-lands-btn"
            onClick={() => onGoToNearbyLands?.()}
          >
            <XeroIcon emoji="🗺️" size={14} /> Open 2D Map (Available Lands)
          </button>
          {onRetryCalibration && (
            <button
              type="button"
              className="btn"
              data-testid="low-light-retry-btn"
              onClick={() => onRetryCalibration()}
            >
              <XeroIcon emoji="🔄" size={14} /> Try Again in Daytime
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
