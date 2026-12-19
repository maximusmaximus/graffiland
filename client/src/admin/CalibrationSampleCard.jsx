import React, { useEffect, useState } from 'react';
import { adminApi } from './adminApi.js';

/**
 * Renders a private admin-only calibration diagnostic sample image (fetched with Bearer/Access
 * auth -> Blob URL) alongside an interactive SVG overlay showing detected room corners
 * (ceiling/wall/floor), dominant floor-wall boundary angle line, and extracted ORB keypoints.
 */
export default function CalibrationSampleCard({ sample, canDelete = false, onDelete = null }) {
  const [blobUrl, setBlobUrl] = useState('');
  const [imgError, setImgError] = useState('');
  const [showOverlay, setShowOverlay] = useState(true);
  const [deleting, setDeleting] = useState(false);

  useEffect(() => {
    if (!sample?.id || !sample?.hasImage) {
      setBlobUrl('');
      return undefined;
    }
    let cancelled = false;
    let createdUrl = '';
    setImgError('');
    adminApi
      .fetchCalibrationSampleBlobUrl(sample.id)
      .then((url) => {
        if (cancelled) {
          URL.revokeObjectURL(url);
          return;
        }
        createdUrl = url;
        setBlobUrl(url);
      })
      .catch((err) => {
        if (!cancelled) setImgError(err?.message || 'Image unavailable');
      });
    return () => {
      cancelled = true;
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [sample?.id, sample?.hasImage]);

  const overlay = sample?.structuralOverlay && typeof sample.structuralOverlay === 'object'
    ? sample.structuralOverlay
    : {};
  const corners = Array.isArray(overlay.corners) ? overlay.corners : [];
  const orbPoints = Array.isArray(overlay.orbPoints) ? overlay.orbPoints : [];
  const floorV =
    overlay.floorHorizonV !== null && overlay.floorHorizonV !== undefined && Number.isFinite(Number(overlay.floorHorizonV))
      ? Number(overlay.floorHorizonV)
      : null;
  const floorLineDeg = Number.isFinite(Number(overlay.floorLineAngleDeg))
    ? Number(overlay.floorLineAngleDeg)
    : 0;
  const floorAngleDeg =
    overlay.floorAngleDeg !== null && overlay.floorAngleDeg !== undefined && Number.isFinite(Number(overlay.floorAngleDeg))
      ? Number(overlay.floorAngleDeg)
      : null;

  // Compute SVG floor-wall line endpoints in normalized 100x75 viewBox
  const vw = 100;
  const vh = 75;
  let floorLineCoords = null;
  if (floorV !== null) {
    const cy = Math.max(8, Math.min(vh - 4, floorV * vh));
    const slope = Math.tan((Math.max(-35, Math.min(35, floorLineDeg)) * Math.PI) / 180);
    const dy = slope * (vw * 0.5);
    floorLineCoords = {
      x1: 0,
      y1: Math.max(2, Math.min(vh - 2, cy - dy)),
      x2: vw,
      y2: Math.max(2, Math.min(vh - 2, cy + dy))
    };
  }

  return (
    <div
      className="adm-cal-sample-card"
      data-testid={`admin-cal-sample-${sample.id}`}
      style={{
        border: '1px solid rgba(255,255,255,0.1)',
        borderRadius: 10,
        padding: 10,
        background: 'rgba(255,255,255,0.03)',
        display: 'flex',
        flexDirection: 'column',
        gap: 8
      }}
    >
      <div
        style={{
          position: 'relative',
          width: '100%',
          aspectRatio: '4 / 3',
          borderRadius: 8,
          overflow: 'hidden',
          background: 'rgba(6, 10, 18, 0.85)',
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center'
        }}
      >
        {blobUrl ? (
          <img
            src={blobUrl}
            alt={`Calibration sample ${sample.id}`}
            style={{ width: '100%', height: '100%', objectFit: 'cover', display: 'block' }}
          />
        ) : (
          <span className="mono" style={{ fontSize: 11, color: 'var(--muted)', padding: 8, textAlign: 'center' }}>
            {imgError || (sample.hasImage ? 'Loading diagnostic frame…' : 'No image attached')}
          </span>
        )}

        {showOverlay && (corners.length > 0 || orbPoints.length > 0 || floorLineCoords) && (
          <svg
            viewBox={`0 0 ${vw} ${vh}`}
            preserveAspectRatio="none"
            style={{
              position: 'absolute',
              inset: 0,
              width: '100%',
              height: '100%',
              pointerEvents: 'none'
            }}
          >
            {floorLineCoords && (
              <>
                <line
                  x1={floorLineCoords.x1}
                  y1={floorLineCoords.y1}
                  x2={floorLineCoords.x2}
                  y2={floorLineCoords.y2}
                  stroke="#fbbf24"
                  strokeWidth="1.2"
                  strokeDasharray="3 2"
                />
                <text
                  x="3"
                  y={Math.max(10, floorLineCoords.y1 - 2.5)}
                  fill="#fde68a"
                  fontSize="4.2"
                  fontFamily="monospace"
                >
                  {floorAngleDeg !== null ? `FLOOR ${floorAngleDeg}°` : 'FLOOR EDGE'}
                </text>
              </>
            )}
            {orbPoints.map((pt, idx) => (
              <circle
                key={`orb-${idx}`}
                cx={Number(pt.u) * vw}
                cy={Number(pt.v) * vh}
                r="0.95"
                fill="rgba(52, 211, 153, 0.85)"
              />
            ))}
            {corners.map((c, idx) => {
              const cx = Number(c.u) * vw;
              const cy = Number(c.v) * vh;
              const color =
                c.zone === 'floor' ? '#f59e0b' : c.zone === 'ceiling' ? '#c084fc' : '#22d3ee';
              return (
                <g key={`corner-${idx}`} stroke={color} strokeWidth="0.9" fill="none">
                  <circle cx={cx} cy={cy} r="2.2" />
                  <line x1={cx - 3.4} y1={cy} x2={cx + 3.4} y2={cy} />
                  <line x1={cx} y1={cy - 3.4} x2={cx} y2={cy + 3.4} />
                </g>
              );
            })}
          </svg>
        )}
      </div>

      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 6, flexWrap: 'wrap' }}>
        <span className="mono" style={{ fontSize: 11, fontWeight: 700 }}>
          {sample.actorLabel || 'Visitor'} · {String(sample.sampleKind || '').replace(/_/g, ' ')}
        </span>
        <div style={{ display: 'flex', gap: 4 }}>
          <button
            type="button"
            className="adm-btn sm"
            onClick={() => setShowOverlay((v) => !v)}
            title="Toggle room corners, floor angle, and ORB feature overlay"
          >
            {showOverlay ? '👁️ Overlay ON' : 'Overlay OFF'}
          </button>
          {canDelete && typeof onDelete === 'function' && (
            <button
              type="button"
              className="adm-btn sm"
              disabled={deleting}
              onClick={async () => {
                setDeleting(true);
                try {
                  await onDelete(sample.id);
                } finally {
                  setDeleting(false);
                }
              }}
            >
              {deleting ? '…' : '🗑'}
            </button>
          )}
        </div>
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 5, fontSize: 10.5 }}>
        <span className="adm-pill mono">{sample.trackingSource || 'sensor'}</span>
        <span className="adm-pill mono">{sample.lightingSlot || 'daylight'}</span>
        <span className="adm-pill teal mono">Q {Math.round(Number(sample.qualityScore || 0) * 100)}%</span>
        <span className="adm-pill mono">Corners: {corners.length}</span>
        {floorAngleDeg !== null && <span className="adm-pill gold mono">Floor {floorAngleDeg}°</span>}
        {sample.pitchDeg != null && <span className="adm-pill mono">Pitch {sample.pitchDeg}°</span>}
        {sample.rollDeg != null && <span className="adm-pill mono">Roll {sample.rollDeg}°</span>}
        {sample.cameraFovDeg != null && (
          <span className="adm-pill mono">FOV {Math.round(Number(sample.cameraFovDeg))}°</span>
        )}
        {sample.gpsAccuracyM != null && <span className="adm-pill mono">GPS ±{Math.round(sample.gpsAccuracyM)}m</span>}
        {sample.reprojErrPx != null && <span className="adm-pill mono">Err {sample.reprojErrPx}px</span>}
      </div>

      {sample.deviceSummary && (
        <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
          📱 {sample.deviceSummary}
        </div>
      )}

      <div className="mono" style={{ fontSize: 10, color: 'var(--muted)' }}>
        {String(sample.createdAt || '').replace('T', ' ').slice(0, 19)} UTC · {Math.round((sample.byteLength || 0) / 1024)} KB
      </div>
    </div>
  );
}
