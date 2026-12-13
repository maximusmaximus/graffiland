import React from 'react';
import { createPortal } from 'react-dom';
import { getOverlayPortalRoot } from '../../utils/portalRoot.js';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Minimal Live Vehicle AR bottom-right two-button dock:
 *   1) Map icon button -> opens the latest Nearby Map of lands/items around the moving vehicle
 *   2) Camera icon button -> captures a clean HD AR screenshot and opens quick Save/Share preview
 *
 * Intentionally excludes all standard mobile studio chrome (top bar, tools, draw buttons,
 * calibration widgets, inspector drawers) so passengers get an unobstructed HD AR view
 * alongside our existing directional arrows (`ARLandGuidanceOverlay`).
 */
export default function VehicleArOverlay({
  onOpenMap = null,
  onTakeScreenshot = null,
  capturing = false,
  shutterFlash = false,
  nearbyCount = 0,
  wakeLockActive = false
}) {
  return (
    <>
      {shutterFlash && (
        <div
          className="ar-snapshot-shutter-flash"
          data-testid="vehicle-ar-shutter-flash"
          aria-hidden="true"
        />
      )}
      <div
        className="vehicle-ar-bottom-dock hud-interactive"
        data-testid="vehicle-ar-bottom-dock"
        data-wake-lock={wakeLockActive ? 'active' : 'off'}
        role="toolbar"
        aria-label="Live Vehicle AR controls"
      >
        <button
          type="button"
          className="vehicle-ar-fab is-camera"
          data-testid="vehicle-ar-camera-btn"
          aria-label="Take HD AR screenshot"
          title="Take HD AR screenshot"
          disabled={capturing}
          onClick={(e) => {
            e.stopPropagation();
            onTakeScreenshot?.();
          }}
        >
          <svg viewBox="0 0 24 24" width="24" height="24" fill="none" aria-hidden="true">
            <path
              d="M4 8.5A2.5 2.5 0 0 1 6.5 6h1.6l1.2-1.8A1.5 1.5 0 0 1 10.55 3.5h2.9a1.5 1.5 0 0 1 1.25.7L15.9 6h1.6A2.5 2.5 0 0 1 20 8.5v9A2.5 2.5 0 0 1 17.5 20h-11A2.5 2.5 0 0 1 4 17.5v-9Z"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <circle cx="12" cy="13" r="3.6" stroke="currentColor" strokeWidth="2" />
          </svg>
        </button>

        <button
          type="button"
          className="vehicle-ar-fab is-map"
          data-testid="vehicle-ar-map-btn"
          aria-label="Open latest nearby map"
          title="Open latest nearby map"
          onClick={(e) => {
            e.stopPropagation();
            onOpenMap?.();
          }}
        >
          <svg viewBox="0 0 24 24" width="23" height="23" fill="none" aria-hidden="true">
            <path
              d="M3.5 6.2 9 4l6 2.4L20.5 4v13.8L15 20l-6-2.4L3.5 20V6.2Z"
              stroke="currentColor"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M9 4v13.6M15 6.4V20"
              stroke="currentColor"
              strokeWidth="1.9"
              strokeLinecap="round"
            />
          </svg>
          {nearbyCount > 0 && (
            <span className="vehicle-ar-map-badge mono" data-testid="vehicle-ar-map-badge">
              {nearbyCount > 99 ? '99+' : nearbyCount}
            </span>
          )}
        </button>
      </div>
    </>
  );
}

/**
 * 1-tap Passenger Safety Confirmation dialog shown when switching into Live Vehicle AR Mode.
 */
export function VehicleArPassengerModal({ open = false, onConfirm = null, onCancel = null }) {
  if (!open) return null;

  const content = (
    <div
      className="vehicle-ar-passenger-backdrop hud-interactive"
      data-testid="vehicle-ar-passenger-modal"
      role="dialog"
      aria-modal="true"
      aria-labelledby="vehicle-ar-passenger-title"
      onClick={(e) => {
        if (e.target === e.currentTarget) onCancel?.();
      }}
    >
      <div className="vehicle-ar-passenger-card">
        <div className="vehicle-ar-passenger-icon" aria-hidden="true">
          <XeroIcon emoji="🚗" size={26} />
        </div>
        <h3 id="vehicle-ar-passenger-title" className="vehicle-ar-passenger-title">
          Live Vehicle AR Mode
        </h3>
        <p className="vehicle-ar-passenger-copy">
          Spot nearby lands &amp; 3D art in HD with directional arrows while riding. Art creation
          stays locked, and Live Vehicle AR automatically exits if the vehicle stops for more than
          10 minutes.
        </p>
        <p className="vehicle-ar-passenger-safety">
          Never use AR while driving. Confirm you are a passenger to continue.
        </p>
        <div className="vehicle-ar-passenger-actions">
          <button
            type="button"
            className="btn btn-primary vehicle-ar-passenger-confirm-btn"
            data-testid="vehicle-ar-confirm-passenger-btn"
            onClick={() => onConfirm?.()}
          >
            I&apos;m a Passenger · Enter HD AR
          </button>
          <button
            type="button"
            className="btn vehicle-ar-passenger-cancel-btn"
            data-testid="vehicle-ar-cancel-passenger-btn"
            onClick={() => onCancel?.()}
          >
            Cancel
          </button>
        </div>
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  return portalRoot ? createPortal(content, portalRoot) : content;
}
