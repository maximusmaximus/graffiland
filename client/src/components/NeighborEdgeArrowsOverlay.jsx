import React, { useId } from 'react';
import { formatLeaderPolylinePoints, routeLeaderPolyline } from '../utils/map3dLabelOverlay.js';

function arrowItemToRect(item, vw = 0) {
  const w = Number(item?.width || 0);
  const h = Number(item?.height || 0);
  const y = Number(item?.y);
  if (w <= 0 || h <= 0 || !Number.isFinite(y)) return null;
  const inset = Number.isFinite(Number(item?.edgeInsetX)) ? Number(item.edgeInsetX) : 6;
  if (item?.placement === 'on-screen') {
    const x = Number(item?.x);
    if (!Number.isFinite(x)) return null;
    return { x: x - w / 2, y: y - h / 2, w, h };
  }
  if (item?.side === 'left') return { x: inset, y: y - h / 2, w, h };
  if (item?.side === 'right' && vw > 0) return { x: vw - inset - w, y: y - h / 2, w, h };
  const x = Number(item?.x);
  if (!Number.isFinite(x)) return null;
  return { x: x - w / 2, y: y - h / 2, w, h };
}

function ArrowGlyph({ deg }) {
  return (
    <span
      className="neighbor-edge-arrow-cap"
      aria-hidden="true"
    >
      <svg
        width="13"
        height="13"
        viewBox="0 0 16 16"
        className="neighbor-edge-arrow-svg"
        style={{ transform: `rotate(${deg}deg)` }}
      >
        <path
          d="M2.5 8H12.2M8.8 3.8L13.2 8L8.8 12.2"
          fill="none"
          stroke="currentColor"
          strokeWidth="2.1"
          strokeLinecap="round"
          strokeLinejoin="round"
        />
      </svg>
    </span>
  );
}

function buildArrowheadPoints(fromX, fromY, targetX, targetY) {
  const dx = targetX - fromX;
  const dy = targetY - fromY;
  const len = Math.hypot(dx, dy);
  if (len < 9) return '';
  const angle = Math.atan2(dy, dx);
  const tipOffset = 3.2;
  const tipX = targetX - tipOffset * Math.cos(angle);
  const tipY = targetY - tipOffset * Math.sin(angle);
  const headLen = 6.8;
  const spread = 0.45;
  const x1 = tipX - headLen * Math.cos(angle - spread);
  const y1 = tipY - headLen * Math.sin(angle - spread);
  const x2 = tipX - headLen * Math.cos(angle + spread);
  const y2 = tipY - headLen * Math.sin(angle + spread);
  return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

/**
 * Renders clickable tags for other lands & sculptures:
 * - On-screen targets (desktop views) render cleanly near their location with a
 *   same-color SVG leader line + arrowhead + anchor dot pointing to that location.
 * - Off-screen targets stay pinned to the viewport edges with directional arrows
 *   so the user can still click them and navigate directly to them.
 */
export default function NeighborEdgeArrowsOverlay({
  arrows = [],
  viewportWidth = 0,
  viewportHeight = 0,
  className = '',
  onSelectParcel = null,
  onSelectSculpture = null
}) {
  const maskBaseId = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  if (!Array.isArray(arrows) || arrows.length === 0) return null;

  const stopPropagation = (e) => {
    e.stopPropagation();
  };

  const onScreenLeaders = arrows.filter(
    (item) =>
      item?.placement === 'on-screen' &&
      Number.isFinite(Number(item.fromX)) &&
      Number.isFinite(Number(item.fromY)) &&
      Number.isFinite(Number(item.targetX)) &&
      Number.isFinite(Number(item.targetY))
  );

  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  const allArrowRects = [];
  for (const item of arrows) {
    const k = item?.id || item?.parcelId || item?.sculptureId;
    const rect = arrowItemToRect(item, vw);
    if (rect) {
      allArrowRects.push({ key: k, rect });
    }
  }
  const maskId = `neighbor-leader-mask-${maskBaseId}`;

  return (
    <div
      className={`neighbor-edge-arrows-layer ${className}`.trim()}
      data-testid="neighbor-edge-arrows-layer"
      onPointerDown={stopPropagation}
      onTouchStart={stopPropagation}
      onMouseDown={stopPropagation}
    >
      {onScreenLeaders.length > 0 && (
        <svg
          className="neighbor-edge-leaders-svg"
          data-testid="neighbor-tag-leaders-svg"
          viewBox={vw > 0 && vh > 0 ? `0 0 ${vw} ${vh}` : undefined}
          width="100%"
          height="100%"
          aria-hidden="true"
        >
          {allArrowRects.length > 0 && (
            <defs>
              <mask id={maskId}>
                <rect
                  x="-1000"
                  y="-1000"
                  width={(vw || 2400) + 2000}
                  height={(vh || 2400) + 2000}
                  fill="#ffffff"
                />
                {allArrowRects.map(({ key: rk, rect }, rIdx) => (
                  <rect
                    key={rk || rIdx}
                    x={rect.x - 2}
                    y={rect.y - 2}
                    width={rect.w + 4}
                    height={rect.h + 4}
                    rx="12"
                    ry="12"
                    fill="#000000"
                  />
                ))}
              </mask>
            </defs>
          )}
          {onScreenLeaders.map((item) => {
            const key = item.id || item.parcelId || item.sculptureId;
            const color =
              item.accentColor || (item.kind === 'sculpture' ? '#00f5d4' : '#ffb703');
            const dotColor =
              item.dotColor || (item.kind === 'sculpture' ? '#eafffc' : '#fff3c4');
            const otherRects = allArrowRects
              .filter((entry) => entry.key !== key)
              .map((entry) => entry.rect);
            const routedPts =
              otherRects.length > 0
                ? routeLeaderPolyline(
                    [
                      { x: Number(item.fromX), y: Number(item.fromY) },
                      { x: Number(item.targetX), y: Number(item.targetY) }
                    ],
                    otherRects,
                    { pad: 3, clearance: 6, viewportWidth: vw, viewportHeight: vh }
                  )
                : [
                    { x: Number(item.fromX), y: Number(item.fromY) },
                    { x: Number(item.targetX), y: Number(item.targetY) }
                  ];
            const prevPt = routedPts[Math.max(0, routedPts.length - 2)];
            const headPts = buildArrowheadPoints(
              prevPt.x,
              prevPt.y,
              item.targetX,
              item.targetY
            );
            const dash = item.isPendingPreview ? '5 4' : undefined;
            const isMultiSeg = routedPts.length > 2;
            const polyStr = isMultiSeg ? formatLeaderPolylinePoints(routedPts) : '';

            return (
              <g
                key={key}
                data-testid="neighbor-tag-leader-line"
                data-kind={item.kind || 'land'}
                data-parcel-id={item.parcelId || undefined}
                data-sculpture-id={item.sculptureId || undefined}
                data-line-color={color}
                data-target-x={item.targetX}
                data-target-y={item.targetY}
                mask={allArrowRects.length > 0 ? `url(#${maskId})` : undefined}
              >
                {isMultiSeg ? (
                  <>
                    <polyline
                      points={polyStr}
                      fill="none"
                      stroke="rgba(4, 10, 20, 0.84)"
                      strokeWidth="3.4"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={dash}
                    />
                    <polyline
                      points={polyStr}
                      fill="none"
                      stroke={color}
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeDasharray={dash}
                    />
                  </>
                ) : (
                  <>
                    <line
                      x1={item.fromX}
                      y1={item.fromY}
                      x2={item.targetX}
                      y2={item.targetY}
                      stroke="rgba(4, 10, 20, 0.84)"
                      strokeWidth="3.4"
                      strokeLinecap="round"
                      strokeDasharray={dash}
                    />
                    <line
                      x1={item.fromX}
                      y1={item.fromY}
                      x2={item.targetX}
                      y2={item.targetY}
                      stroke={color}
                      strokeWidth="1.75"
                      strokeLinecap="round"
                      strokeDasharray={dash}
                    />
                  </>
                )}
                {headPts && <polygon points={headPts} fill={color} />}
                <circle
                  cx={item.targetX}
                  cy={item.targetY}
                  r="4.2"
                  fill="rgba(4, 10, 20, 0.84)"
                />
                <circle
                  cx={item.targetX}
                  cy={item.targetY}
                  r="2.8"
                  fill={dotColor}
                  stroke={color}
                  strokeWidth="1.4"
                />
              </g>
            );
          })}
        </svg>
      )}

      {arrows.map((item) => {
        const isOnScreen = item.placement === 'on-screen';
        const isSculpture = item.kind === 'sculpture';
        const accentColor = item.accentColor || (isSculpture ? '#00f5d4' : '#ffb703');
        const textColor = item.textColor || (isSculpture ? '#d9fff9' : '#fff3c4');

        const arrowOnLeft =
          !isOnScreen &&
          (item.side === 'left' ||
            ((item.side === 'top' || item.side === 'bottom') &&
              Math.cos((item.arrowDeg * Math.PI) / 180) < -0.15));

        const inset = Number.isFinite(Number(item.edgeInsetX)) ? Number(item.edgeInsetX) : 6;
        const posStyle = isOnScreen
          ? { left: `${item.x}px`, top: `${item.y}px` }
          : item.side === 'left'
            ? { left: `${inset}px`, top: `${item.y}px` }
            : item.side === 'right'
              ? { right: `${inset}px`, top: `${item.y}px` }
              : { left: `${item.x}px`, top: `${item.y}px` };

        const btnStyle = {
          ...posStyle,
          '--tag-accent': accentColor,
          '--tag-text': textColor
        };

        const itemKey = item.id || item.parcelId || item.sculptureId;
        const ariaLabel = isSculpture
          ? `Select sculpture ${item.fullLabel}${
              item.distanceLabel ? `, ${item.distanceLabel} away` : ''
            }`
          : `Select neighboring land ${item.fullLabel}${
              item.distanceLabel ? `, ${item.distanceLabel} away` : ''
            }`;

        return (
          <button
            key={itemKey}
            type="button"
            className={`neighbor-edge-arrow-btn ${
              isOnScreen
                ? 'is-on-screen'
                : `is-${item.side} ${arrowOnLeft ? 'has-arrow-left' : 'has-arrow-right'}`
            } ${isSculpture ? 'is-sculpture' : 'is-land'}`}
            data-testid="neighbor-edge-arrow"
            data-kind={item.kind || 'land'}
            data-placement={isOnScreen ? 'on-screen' : 'edge'}
            data-tag-color={accentColor}
            data-parcel-id={item.parcelId || undefined}
            data-sculpture-id={item.sculptureId || undefined}
            data-edge-side={item.side}
            data-arrow-deg={item.arrowDeg}
            style={btnStyle}
            aria-label={ariaLabel}
            title={`Jump to ${item.fullLabel}${
              item.distanceLabel ? ` (${item.distanceLabel})` : ''
            }`}
            onClick={(e) => {
              e.stopPropagation();
              if (isSculpture) {
                onSelectSculpture?.(item.sculpture);
              } else {
                onSelectParcel?.(item.parcel);
              }
            }}
          >
            {isOnScreen ? (
              <span className="neighbor-edge-arrow-body is-on-screen">
                <span className="neighbor-onscreen-dot" aria-hidden="true" />
                <span className="neighbor-edge-arrow-name">{item.label}</span>
                {item.distanceLabel && (
                  <span className="neighbor-edge-arrow-dist mono">{` ${item.distanceLabel}`}</span>
                )}
              </span>
            ) : (
              <>
                {arrowOnLeft && <ArrowGlyph deg={item.arrowDeg} />}
                <span className="neighbor-edge-arrow-body">
                  <span className="neighbor-edge-arrow-name">{item.label}</span>
                  {item.distanceLabel && (
                    <span className="neighbor-edge-arrow-dist mono">{` ${item.distanceLabel}`}</span>
                  )}
                </span>
                {!arrowOnLeft && <ArrowGlyph deg={item.arrowDeg} />}
              </>
            )}
          </button>
        );
      })}
    </div>
  );
}
