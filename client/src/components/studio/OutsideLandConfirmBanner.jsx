import React from 'react';
import { formatDistance } from '../../utils/measurementUnits.js';
import InfoTip from '../InfoTip.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Interactive confirmation prompt shown when a user moves away from (or drifts outside of)
 * the initial Land where they placed their sculpture or 3D model.
 * - Offers Yes (place outside -> creates their own new Land, explained inside an "i" InfoTip)
 * - Offers No (activates dashed directional arrows guiding them back to the initial Land)
 */
export default function OutsideLandConfirmBanner({
  landName = 'Land',
  distanceMeters = null,
  isCatalogModel = false,
  unitSystem = 'imperial',
  onConfirmOutside,
  onGuideBackToLand
}) {
  const artLabel = isCatalogModel ? '3D model' : 'sculpture';
  const distLabel =
    Number.isFinite(Number(distanceMeters)) && Number(distanceMeters) > 0
      ? formatDistance(Number(distanceMeters), unitSystem, { compact: true })
      : '';

  return (
    <div
      className="outside-land-confirm-banner hud-interactive"
      data-testid="outside-land-confirm-banner"
      role="dialog"
      aria-label={`Confirm placing ${artLabel} outside ${landName}`}
    >
      <div className="outside-land-confirm-head">
        <span className="outside-land-confirm-title">
          <XeroIcon emoji="📍" size={14} />
          <span>Moved outside &ldquo;{landName}&rdquo;</span>
          {distLabel && <span className="outside-land-dist mono">{distLabel}</span>}
        </span>
      </div>

      <div className="outside-land-confirm-question">
        <span>
          Are you OK placing this {artLabel} outside <strong>{landName}</strong>?
        </span>
        <InfoTip title="Creating Your Own Land" mode="popover" align="right">
          <div data-testid="outside-land-info-body">
            Placing your {artLabel} outside <strong>{landName}</strong> means you are making your
            own new Land right at this spot when you publish.
          </div>
        </InfoTip>
      </div>

      <div className="outside-land-confirm-actions">
        <button
          type="button"
          className="btn btn-sm btn-primary"
          data-testid="outside-land-yes-btn"
          onClick={onConfirmOutside}
        >
          <XeroIcon emoji="✅" size={13} /> Yes, Place Outside
        </button>
        <button
          type="button"
          className="btn btn-sm"
          data-testid="outside-land-no-btn"
          onClick={onGuideBackToLand}
        >
          <XeroIcon emoji="↩️" size={13} /> No, Guide Me Back
        </button>
      </div>
    </div>
  );
}
