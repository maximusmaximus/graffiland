import React, { useEffect, useMemo } from 'react';
import { resolveLandColorTheme } from '../../utils/landMapHelpers.js';

/**
 * Floating 3D-tracked land name labels in the live Mobile AR camera view.
 * - Tracks the exact 3D center of each nearby land prism (< 300 ft) at 60fps via
 *   direct DOM transforms driven by `ARViewportCanvas` (`labelRegistryRef`), with
 *   zero React re-renders per frame.
 * - Keeps the top AR view uncluttered: zero Chat buttons on top labels, and
 *   automatically hides inside-land / top-banner duplicate labels when requested.
 */
export default function ARFloatingLandLabels({
  lands = [],
  selectedLandId = '',
  hideInsideLands = false,
  suppressedParcelIds = null,
  labelRegistryRef = null,
  projectedLabels = null,
  onInspectLand = null,
  onOpenLandPreview = null
}) {
  const visibleLands = useMemo(() => {
    if (!Array.isArray(lands) || lands.length === 0) return [];
    const suppressedSet =
      Array.isArray(suppressedParcelIds) && suppressedParcelIds.length > 0
        ? new Set(suppressedParcelIds.filter(Boolean))
        : null;
    return lands.filter((land) => {
      if (!land?.parcelId) return false;
      if (hideInsideLands && land.isInside) return false;
      if (suppressedSet && suppressedSet.has(land.parcelId)) return false;
      return true;
    });
  }, [lands, hideInsideLands, suppressedParcelIds]);

  const projectedByParcelId = useMemo(() => {
    if (!Array.isArray(projectedLabels)) return null;
    const map = new Map();
    for (const item of projectedLabels) {
      if (item?.parcelId) map.set(item.parcelId, item);
    }
    return map;
  }, [projectedLabels]);

  useEffect(() => {
    if (!labelRegistryRef) return undefined;
    if (!labelRegistryRef.current) {
      labelRegistryRef.current = {
        pills: new Map(),
        leaders: new Map()
      };
    }
    const reg = labelRegistryRef.current;
    const activeIds = new Set(visibleLands.map((l) => l?.parcelId).filter(Boolean));
    for (const key of Array.from(reg.pills.keys())) {
      if (!activeIds.has(key)) reg.pills.delete(key);
    }
    for (const key of Array.from(reg.leaders.keys())) {
      if (!activeIds.has(key)) reg.leaders.delete(key);
    }
    return undefined;
  }, [labelRegistryRef, visibleLands]);

  if (visibleLands.length === 0) {
    return null;
  }

  return (
    <div
      className="ar-floating-land-layer"
      data-testid="ar-floating-land-labels"
      aria-label="Nearby AR lands"
    >
      <svg className="ar-floating-land-leaders" aria-hidden="true">
        {visibleLands.map((land) => {
          if (!land?.parcelId) return null;
          const theme = resolveLandColorTheme({ ...land, frozen: land.isFrozen ?? land.frozen });
          const color = land.isInside || selectedLandId === land.parcelId
            ? theme.needsHumanArt
              ? '#ffb703'
              : '#ff3e9d'
            : theme.outerColor || '#00f5d4';
          const proj = projectedByParcelId ? projectedByParcelId.get(land.parcelId) : null;
          const showSvg = Boolean(proj?.visible && proj?.showLeader);

          return (
            <g
              key={land.parcelId}
              data-parcel-id={land.parcelId}
              style={{ display: showSvg ? '' : 'none' }}
              ref={(el) => {
                if (!labelRegistryRef) return;
                if (!labelRegistryRef.current) {
                  labelRegistryRef.current = { pills: new Map(), leaders: new Map() };
                }
                if (el) {
                  labelRegistryRef.current.leaders.set(land.parcelId, el);
                } else {
                  labelRegistryRef.current.leaders.delete(land.parcelId);
                }
              }}
            >
              <line
                className="ar-floating-leader-shadow"
                x1={proj ? proj.pillX : 0}
                y1={proj ? proj.pillY + 18 : 0}
                x2={proj ? proj.anchorX : 0}
                y2={proj ? proj.anchorY : 0}
                stroke="rgba(4, 10, 20, 0.7)"
                strokeWidth="3.2"
                strokeLinecap="round"
              />
              <line
                className="ar-floating-leader-line"
                x1={proj ? proj.pillX : 0}
                y1={proj ? proj.pillY + 18 : 0}
                x2={proj ? proj.anchorX : 0}
                y2={proj ? proj.anchorY : 0}
                stroke={color}
                strokeOpacity="0.92"
                strokeWidth="1.6"
                strokeLinecap="round"
              />
              <circle
                className="ar-floating-leader-dot"
                cx={proj ? proj.anchorX : 0}
                cy={proj ? proj.anchorY : 0}
                r="3.4"
                fill={color}
                stroke="#ffffff"
                strokeWidth="1.2"
              />
            </g>
          );
        })}
      </svg>

      {visibleLands.map((land) => {
        if (!land?.parcelId) return null;
        const displayName = land.displayName || land.customName || 'Land';
        const isInside = Boolean(land.isInside);
        const isSelected = Boolean(selectedLandId && selectedLandId === land.parcelId);
        const theme = resolveLandColorTheme({ ...land, frozen: land.isFrozen ?? land.frozen });
        const dotColor = isInside || isSelected
          ? theme.needsHumanArt
            ? '#ffb703'
            : '#ff3e9d'
          : theme.outerColor || '#00f5d4';

        const proj = projectedByParcelId ? projectedByParcelId.get(land.parcelId) : null;
        const hasInitialProjection = Boolean(proj?.visible);
        const initialStyle = hasInitialProjection
          ? {
              transform: `translate3d(${proj.pillX}px, ${proj.pillY}px, 0) translate(-50%, -50%)`,
              opacity: 1,
              visibility: 'visible',
              pointerEvents: 'auto'
            }
          : {
              transform: 'translate3d(-9999px, -9999px, 0)',
              opacity: 0,
              visibility: 'hidden',
              pointerEvents: 'none'
            };

        return (
          <div
            key={land.parcelId}
            className={`ar-floating-land-pill${isInside ? ' is-inside' : ''}${
              isSelected ? ' is-selected' : ''
            }${proj?.mode === 'docked-inside' ? ' is-docked-inside' : ''}`}
            data-testid="ar-floating-land-label"
            data-parcel-id={land.parcelId}
            data-inside={isInside ? 'true' : 'false'}
            data-tracking-mode={proj?.mode || 'hidden'}
            style={initialStyle}
            ref={(el) => {
              if (!labelRegistryRef) return;
              if (!labelRegistryRef.current) {
                labelRegistryRef.current = { pills: new Map(), leaders: new Map() };
              }
              if (el) {
                labelRegistryRef.current.pills.set(land.parcelId, el);
              } else {
                labelRegistryRef.current.pills.delete(land.parcelId);
              }
            }}
          >
            <button
              type="button"
              className="ar-floating-land-name-btn"
              data-testid="ar-floating-land-name-btn"
              onClick={(e) => {
                e.stopPropagation();
                onInspectLand?.(land);
              }}
              aria-label={`Inspect ${displayName}`}
              title={`Open ${displayName}`}
            >
              <span
                className="ar-floating-land-dot"
                style={{ background: dotColor }}
                aria-hidden="true"
              />
              <span className="ar-floating-land-name">{displayName}</span>
            </button>
            {typeof onOpenLandPreview === 'function' && (
              <button
                type="button"
                className="ar-floating-land-details-btn"
                data-testid="ar-floating-land-details-btn"
                data-parcel-id={land.parcelId}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenLandPreview(land);
                }}
                aria-label={`Show Details — open full preview for ${displayName}`}
                title={`Open full preview & details for ${displayName}`}
              >
                Show Details
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}
