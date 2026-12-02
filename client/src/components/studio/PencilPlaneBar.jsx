import React from 'react';
import InfoTip from '../InfoTip.jsx';
import XeroIcon from '../XeroIcon.jsx';

/**
 * Compact single-plane status & plane-switcher pill shown while Pencil (`✏️`) is active.
 * Keeps all Pencil pixels on one locked plane at a time and lets users switch to another plane
 * with one tap.
 */
export default function PencilPlaneBar({
  surfaceAnchor = null,
  awaitingPlaneSwitch = false,
  onLockCurrentPlane = null,
  onSwitchPlane = null
}) {
  const isLocked = Boolean(surfaceAnchor?.locked);
  const planeLabel = isLocked ? String(surfaceAnchor?.label || 'Locked Plane') : '';

  return (
    <div
      className={`pencil-plane-bar hud-interactive ${isLocked ? 'is-locked' : 'is-selecting'}`}
      data-testid="pencil-plane-bar"
      data-plane-locked={isLocked ? 'true' : 'false'}
      data-awaiting-switch={awaitingPlaneSwitch ? 'true' : 'false'}
      role="status"
      aria-live="polite"
    >
      <span className="pencil-plane-icon" aria-hidden="true">
        <XeroIcon emoji={isLocked ? '📐' : '🎯'} size={13} />
      </span>
      <span className="pencil-plane-label" data-testid="pencil-plane-label">
        {isLocked
          ? `Plane: ${planeLabel}`
          : awaitingPlaneSwitch
            ? 'Tap a new surface to switch plane'
            : 'Select a plane to draw'}
      </span>
      {isLocked ? (
        <button
          type="button"
          className="pencil-plane-action-btn"
          data-testid="pencil-switch-plane-btn"
          onClick={() => onSwitchPlane?.()}
        >
          Switch Plane
        </button>
      ) : (
        <button
          type="button"
          className="pencil-plane-action-btn is-primary"
          data-testid="pencil-lock-plane-btn"
          onClick={() => onLockCurrentPlane?.()}
        >
          Lock Plane
        </button>
      )}
      <span data-testid="pencil-plane-info-wrap">
        <InfoTip title="Single-Plane Pencil" align="right" mode="popover">
          <strong>Pencil</strong> locks all pixels onto your selected plane so every block stays flat
          and aligned on that surface. Tap <strong>Switch Plane</strong> (or tap the locked center
          circle) anytime to select another plane — once selected, you&apos;ll draw on that new plane
          only.
        </InfoTip>
      </span>
    </div>
  );
}
