import React, { useEffect, useRef } from 'react';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Shown when the live camera is too dark during AR calibration.
 * Dismisses the mapping view, tells the user full AR placement items require brighter lighting,
 * and routes click-off / close / primary CTA straight into the Nearby Lands view.
 */
export default function CalibrationLowLightModal({
  onGoToNearbyLands,
  onRetryCalibration = null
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

  return (
    <div
      className="modal-backdrop calibration-low-light-backdrop"
      role="dialog"
      aria-modal="true"
      aria-label="Area too dark for AR calibration"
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
              Area Too Dark to Calibrate
            </h2>
          </div>
          <button
            type="button"
            className="btn btn-xs"
            data-testid="low-light-close-btn"
            aria-label="Close and view nearby lands"
            onClick={() => onGoToNearbyLands?.()}
          >
            <XeroIcon emoji="✕" size={13} />
          </button>
        </div>

        <p className="calibration-low-light-body">
          Your camera view is too dark to map your surroundings, so you can&apos;t use full AR
          features or position items until the area is brighter.
        </p>

        <p className="calibration-low-light-highlight" data-testid="low-light-well-lit-note">
          <XeroIcon emoji="💡" size={15} />
          <span>Try again to use the placement items when the scene is well lit.</span>
        </p>

        <div className="calibration-low-light-actions">
          <button
            type="button"
            className="btn btn-primary"
            data-testid="low-light-nearby-lands-btn"
            onClick={() => onGoToNearbyLands?.()}
          >
            <XeroIcon emoji="🗺️" size={14} /> View Nearby Lands
          </button>
          {onRetryCalibration && (
            <button
              type="button"
              className="btn"
              data-testid="low-light-retry-btn"
              onClick={() => onRetryCalibration()}
            >
              <XeroIcon emoji="🔄" size={14} /> Try Again When Lit
            </button>
          )}
        </div>
      </div>
    </div>
  );
}
