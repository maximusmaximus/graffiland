import React from 'react';
import { formatDistance } from '../../utils/measurementUnits.js';
import InfoTip from '../InfoTip.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Non-destructive popup warning shown when a user's artwork drifts outside the initial Land
 * they started working on.
 * - "Navigate to Land" activates dashed directional return guidance back to the initial Land.
 * - "I want my own land for this" approves creating their own new Land at their current spot.
 * - Dismissing the popup (or clearing its matching Notification) NEVER clears or breaks active drawing.
 */
export default function OutsideLandConfirmBanner({
  landName = 'Land',
  distanceMeters = null,
  isCatalogModel = false,
  unitSystem = 'imperial',
  onConfirmOutside,
  onGuideBackToLand,
  onDismiss = null
}) {
  const artLabel = isCatalogModel ? '3D model' : 'artwork';
  const distLabel =
    Number.isFinite(Number(distanceMeters)) && Number(distanceMeters) > 0
      ? formatDistance(Number(distanceMeters), unitSystem, { compact: true })
      : '';

  return (
    <div
      className="outside-land-confirm-backdrop hud-interactive"
      onPointerDown={(e) => e.stopPropagation()}
      onClick={(e) => e.stopPropagation()}
    >
      <div
        className="outside-land-confirm-banner hud-interactive"
        data-testid="outside-land-confirm-banner"
        role="dialog"
        aria-modal="false"
        aria-label={`Artwork drifted outside ${landName}`}
      >
        <div className="outside-land-confirm-head">
          <span className="outside-land-confirm-title">
            <XeroIcon emoji="⚠️" size={18} />
            <span>Drifted outside &ldquo;{landName}&rdquo;</span>
            {distLabel && <span className="outside-land-dist mono">{distLabel}</span>}
          </span>
          {typeof onDismiss === 'function' && (
            <button
              type="button"
              className="outside-land-dismiss-btn is-red-close-btn"
              data-testid="outside-land-dismiss-btn"
              aria-label="Dismiss drift warning"
              title="Hide popup (still saved in Notifications)"
              onClick={(e) => {
                e.stopPropagation();
                onDismiss();
              }}
            >
              <XeroIcon emoji="❌" size={11} />
            </button>
          )}
        </div>

        <div className="outside-land-confirm-question">
          <span>
            Your {artLabel} drifted outside <strong>{landName}</strong>. Choose whether to head
            back or make your own new land here.
          </span>
          <InfoTip title="Creating Your Own Land" mode="popover" align="right">
            <div data-testid="outside-land-info-body">
              Choosing &ldquo;I want my own land for this&rdquo; means you are making your own new
              Land right at this spot when you publish. Your current drawing stays completely safe.
            </div>
          </InfoTip>
        </div>

        <div className="outside-land-confirm-actions">
          <button
            type="button"
            className="btn btn-sm btn-primary outside-land-nav-btn"
            data-testid="outside-land-no-btn"
            data-action="navigate-to-land"
            onClick={(e) => {
              e.stopPropagation();
              onGuideBackToLand?.();
            }}
          >
            <XeroIcon emoji="🧭" size={17} /> Navigate to Land
          </button>
          <button
            type="button"
            className="btn btn-sm outside-land-own-btn"
            data-testid="outside-land-yes-btn"
            data-action="make-own-land"
            onClick={(e) => {
              e.stopPropagation();
              onConfirmOutside?.();
            }}
          >
            <XeroIcon emoji="🌱" size={17} /> I want my own land for this
          </button>
        </div>
      </div>
    </div>
  );
}
