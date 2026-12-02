import React from 'react';
import InfoTip from '../InfoTip.jsx';
import { SnapshotCameraIcon } from '../SnapshotActionIcons.jsx';
import SnapshotInfoTipContent from '../SnapshotInfoTipContent.jsx';

/**
 * Clean viewfinder overlay shown ONLY while Camera Snapshot Mode is active.
 * Note: This DOM layer is NEVER included in captured snapshots (which composite only the
 * live rear camera video + Three.js 3D lands & models with zero labels or screen chrome).
 */
export default function ARSnapshotOverlay({
  stillness = { state: 'aim', progress: 0, target: null },
  capturing = false,
  shutterFlash = false,
  snapshotStatus = null,
  onExit = null
}) {
  const progress = Math.max(0, Math.min(1, Number(stillness?.progress || 0)));
  const target = stillness?.target || null;
  const isHolding = stillness?.state === 'holding' && progress > 0.04;
  const isCooldown = stillness?.state === 'cooldown';

  const ringRadius = 32;
  const ringCirc = 2 * Math.PI * ringRadius;
  const dashOffset = ringCirc * (1 - progress);

  const targetLabel = target?.modelName
    ? `${target.modelName}${target.landName ? ` · ${target.landName}` : ''}`
    : target?.landName || '';

  const statusCopy = capturing
    ? 'Saving clean AR snapshot…'
    : isCooldown
    ? 'Captured! Move or aim at another Land/Model'
    : isHolding && targetLabel
    ? `Hold still… ${Math.max(0.1, ((1 - progress) * 2)).toFixed(1)}s · ${targetLabel}`
    : targetLabel
    ? `Hold phone still 2s · ${targetLabel}`
    : 'Point camera at a Land or 3D Model & hold still 2s';

  return (
    <div
      className={`ar-snapshot-overlay ${isHolding ? 'is-holding' : ''}`}
      data-testid="ar-snapshot-overlay"
      data-stillness-state={stillness?.state || 'aim'}
      data-stillness-progress={progress.toFixed(2)}
    >
      {/* Subtle shutter flash when 2s stillness triggers auto-capture */}
      {shutterFlash && (
        <div
          className="ar-snapshot-shutter-flash"
          data-testid="ar-snapshot-shutter-flash"
          aria-hidden="true"
        />
      )}

      {/* Subtle viewfinder corner brackets */}
      <div className="ar-snapshot-viewfinder-frame" aria-hidden="true">
        <span className="ar-vf-corner is-tl" />
        <span className="ar-vf-corner is-tr" />
        <span className="ar-vf-corner is-bl" />
        <span className="ar-vf-corner is-br" />
      </div>

      {/* Top-Left Exit + "i" Info on saving & auto-minting */}
      <div className="ar-snapshot-top-bar hud-interactive">
        <button
          type="button"
          className="top-mini-pill ar-snapshot-exit-btn"
          data-testid="ar-snapshot-exit-btn"
          onClick={onExit}
        >
          ← Back
        </button>
        <span className="ar-snapshot-mode-pill">
          <SnapshotCameraIcon size={14} />
          <span>Snapshot Mode</span>
          <InfoTip title="How Camera Snapshot Mode Works" mode="popover" align="left">
            <SnapshotInfoTipContent snapshotStatus={snapshotStatus} />
          </InfoTip>
        </span>
      </div>

      {/* Center 2-Second Stillness Progress Ring */}
      <div
        className={`ar-snapshot-center-ring ${isHolding ? 'is-active' : ''} ${
          target ? 'has-target' : ''
        }`}
        aria-hidden="true"
      >
        <svg viewBox="0 0 76 76" width="76" height="76">
          <circle
            cx="38"
            cy="38"
            r={ringRadius}
            fill="none"
            stroke="rgba(255, 255, 255, 0.24)"
            strokeWidth="3.2"
          />
          <circle
            cx="38"
            cy="38"
            r={ringRadius}
            fill="none"
            stroke={progress > 0.72 ? '#ffd166' : '#00f5d4'}
            strokeWidth="3.8"
            strokeLinecap="round"
            strokeDasharray={ringCirc}
            strokeDashoffset={dashOffset}
            transform="rotate(-90 38 38)"
          />
        </svg>
      </div>

      {/* Bottom Viewfinder Status Pill */}
      <div className="ar-snapshot-bottom-pill" data-testid="ar-snapshot-status-pill" role="status">
        <span className={`ar-snapshot-dot ${target ? 'is-locked' : ''}`} aria-hidden="true" />
        <span>{statusCopy}</span>
      </div>
    </div>
  );
}
