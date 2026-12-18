import React, { useEffect, useMemo, useRef, useState } from 'react';
import { KEY_CAROUSEL_SLOT_PX, KEY_TOOLS } from '../../hooks/useVoxelBrush.js';
import { markModalOpenedFromPointerUp } from '../../utils/modalBackdropGuard.js';
import { shouldShowDrawDoneCheckbox } from '../../utils/publishReturnView.js';
import {
  loadToolUsageCounts,
  orderToolsByFrequentPairing,
  subscribeToolUsage
} from '../../utils/toolUsageOrder.js';
import { formatSmallStepLength, useMeasurementUnits } from '../../utils/measurementUnits.js';
import { normalizeSpraycanSizes } from '../../../../shared/voxelStroke.mjs';
import XeroIcon from '../XeroIcon.jsx';
import SpraycanIcon from './SpraycanIcon.jsx';

export default function ToolCarouselBar({
  activeKeyTool,
  toolAvailability,
  allowSearchTool = true,
  toolUsageCounts = null,
  canTouch,
  swipeDragPx,
  isDraggingKey,
  painting,
  mode,
  dockOpen,
  hasArSelectCard = false,
  calibrationActive = false,
  voxelsLength,
  placedCatalogItem = null,
  transformCollision = null,
  onAutoFitPlacement = null,
  onRecenterCatalogHere = null,
  onRemoveCatalogItem = null,
  onDonePublish = null,
  artTransform,
  onSetArtTransform,
  onToggleTransformLock,
  onStepKeyTool,
  onKeyPointerDown,
  onKeyPointerMove,
  onKeyPointerUp,
  onKeyPointerCancel,
  spraycanStartPx = 1,
  spraycanEndPx = 6,
  onOpenPaletteOptions = null
}) {
  const { unitSystem } = useMeasurementUnits();
  const [storedUsageCounts, setStoredUsageCounts] = useState(() => loadToolUsageCounts());
  useEffect(() => {
    if (toolUsageCounts) return undefined;
    setStoredUsageCounts(loadToolUsageCounts());
    return subscribeToolUsage(() => {
      setStoredUsageCounts(loadToolUsageCounts());
    });
  }, [toolUsageCounts]);

  const effectiveUsageCounts = toolUsageCounts || storedUsageCounts;
  const baseTools = useMemo(
    () => (allowSearchTool ? KEY_TOOLS : KEY_TOOLS.filter((t) => t.id !== 'search')),
    [allowSearchTool]
  );
  const computedOrderedTools = useMemo(
    () => orderToolsByFrequentPairing(baseTools, effectiveUsageCounts),
    [baseTools, effectiveUsageCounts]
  );
  // Keep tool ordering stable while a pointer swipe is actively in progress.
  const frozenToolsRef = useRef(computedOrderedTools);
  if (!isDraggingKey) {
    frozenToolsRef.current = computedOrderedTools;
  }
  const visibleTools = isDraggingKey ? frozenToolsRef.current : computedOrderedTools;
  const idx = visibleTools.findIndex((t) => t.id === activeKeyTool);
  const safeIdx = idx >= 0 ? idx : 0;
  const activeItem = visibleTools[safeIdx] || visibleTools[0];
  const slots = [-2, -1, 0, 1, 2];
  const activeAvail = toolAvailability[activeItem.id] || { usable: true, reason: '' };
  const activeUnavailable = !activeAvail.usable;
  const showDonePublishCheckbox = shouldShowDrawDoneCheckbox({
    voxelsLength,
    placedCatalogItem,
    mode,
    hasDoneHandler: typeof onDonePublish === 'function',
    calibrationActive
  });

  return (
    <>
      {showDonePublishCheckbox && (
        <div
          className={`draw-done-center-dock hud-interactive ${
            dockOpen ? 'hide-on-dock-mobile' : ''
          } ${hasArSelectCard ? 'has-ar-select-card' : ''}`.trim()}
          data-testid="draw-done-center-dock"
          data-placement="above-calibration-fab"
          data-above-ar-card={hasArSelectCard ? 'true' : 'false'}
        >
          <button
            type="button"
            className="key-done-publish-btn hud-interactive"
            data-testid="draw-done-publish-btn"
            data-placement="above-calibration-fab"
            aria-label="Done drawing or painting — go to Publish view"
            title="Done — go to Publish view"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              markModalOpenedFromPointerUp();
              onDonePublish?.();
            }}
          >
            <span className="key-done-checkbox" aria-hidden="true">
              <XeroIcon emoji="☑️" size={22} />
            </span>
            <span>Done</span>
          </button>
        </div>
      )}

      <div className="key-carousel hud-interactive" data-testid="key-carousel">
        <div className="key-tool-caption-row">
          <div className={`key-tool-caption ${activeUnavailable ? 'is-unavailable' : ''}`}>
            <XeroIcon emoji={activeUnavailable ? '🔒' : '🔑'} size={12} />
            <span>{activeItem.label}</span>
            {activeItem.experimental && (
              <span
                className="tool-experimental-badge"
                data-testid="tool-caption-experimental-badge"
              >
                {activeItem.badge || 'Experimental'}
              </span>
            )}
            <span className="key-tool-hint">
              {activeUnavailable
                ? '· Tap for fix'
                : activeAvail.needsAuth
                ? '· Tap to sign in'
                : canTouch
                ? '· Swipe'
                : '· Arrows / Swipe'}
            </span>
          </div>
          {activeItem.id === 'spraycan' && typeof onOpenPaletteOptions === 'function' && (() => {
            const sizes = normalizeSpraycanSizes(spraycanStartPx, spraycanEndPx);
            return (
              <button
                type="button"
                className="spraycan-taper-quick-pill hud-interactive"
                data-testid="spraycan-taper-quick-pill"
                aria-label={`Spraycan calligraphy taper ${sizes.smallPx}px to ${sizes.bigPx}px — tap to adjust`}
                onPointerDown={(e) => e.stopPropagation()}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenPaletteOptions();
                }}
              >
                <span className="spraycan-taper-preview-wedge" aria-hidden="true" />
                <span className="mono">{sizes.smallPx}px → {sizes.bigPx}px</span>
              </button>
            );
          })()}
        </div>
        <div className="key-carousel-row">
          {!canTouch && (
            <button
              type="button"
              className="key-arrow-btn"
              onClick={() => onStepKeyTool(-1, { visibleTools })}
              aria-label="Previous tool"
              title="Previous tool"
            >
              <XeroIcon emoji="◀️" size={13} />
            </button>
          )}

          <div
            className={`key-carousel-track ${isDraggingKey ? 'dragging' : ''}`}
            onPointerDown={onKeyPointerDown}
            onPointerMove={(e) => onKeyPointerMove(e, visibleTools)}
            onPointerUp={(e) => onKeyPointerUp(e, visibleTools)}
            onPointerCancel={onKeyPointerCancel}
            onContextMenu={(e) => e.preventDefault()}
            role="group"
            aria-label="Fluid bottom tool switcher (swipe left or right)"
          >
            {slots.map((rel) => {
              const toolIdx =
                (((safeIdx + rel) % visibleTools.length) + visibleTools.length) % visibleTools.length;
              const item = visibleTools[toolIdx];
              const itemAvail = toolAvailability[item.id] || { usable: true, reason: '' };
              const isUnavailable = !itemAvail.usable;
              const offsetPx = rel * KEY_CAROUSEL_SLOT_PX + swipeDragPx;
              const distNorm = Math.min(2, Math.abs(offsetPx) / KEY_CAROUSEL_SLOT_PX);
              const scale = Math.max(0.58, 1 - distNorm * 0.22);
              const opacity = Math.max(0.08, 1 - distNorm * 0.56);
              const isCenterSlot = rel === 0;
              return (
                <button
                  key={`${rel}-${item.id}`}
                  type="button"
                  data-tool-rel={rel}
                  data-tool-id={item.id}
                  data-slot-faded={isCenterSlot ? 'false' : 'true'}
                  data-testid={isCenterSlot ? `key-slot-center-${item.id}` : `key-slot-${item.id}`}
                  aria-disabled={isUnavailable || undefined}
                  className={`key-slot-btn ${isCenterSlot ? `is-center tool-${item.id} ${painting ? 'painting' : ''}` : 'is-neighbor'} ${isUnavailable ? 'is-unavailable' : ''}`}
                  style={{
                    transform: `translate(-50%, -50%) translateX(${offsetPx}px) scale(${scale})`,
                    opacity: isUnavailable ? opacity * 0.44 : opacity,
                    zIndex: isCenterSlot ? 4 : 3 - Math.abs(rel),
                    transition: isDraggingKey
                      ? 'none'
                      : 'transform 0.24s cubic-bezier(0.22, 1, 0.36, 1), opacity 0.2s ease'
                  }}
                  aria-label={
                    isCenterSlot
                      ? `${item.label} tool button (${isUnavailable ? itemAvail.reason : item.hint})`
                      : `Switch to ${item.label}${isUnavailable ? ` — ${itemAvail.reason}` : ''}`
                  }
                  title={isUnavailable ? itemAvail.reason : item.hint}
                >
                  <span className="key-slot-icon" aria-hidden="true">
                    {item.id === 'spraycan' ? (
                      <SpraycanIcon size={isCenterSlot ? 24 : 20} />
                    ) : (
                      <XeroIcon emoji={item.emoji} size={isCenterSlot ? 25 : 21} />
                    )}
                    {item.experimental && (
                      <span
                        className="key-slot-exp-tag"
                        data-testid={`tool-slot-exp-${item.id}`}
                      >
                        EXP
                      </span>
                    )}
                  </span>
                  <span
                    className={`key-slot-label ${isCenterSlot ? 'is-center' : 'is-faded'}`}
                    data-testid={
                      isCenterSlot ? `key-slot-label-center-${item.id}` : `key-slot-label-${item.id}`
                    }
                  >
                    {item.label}
                  </span>
                </button>
              );
            })}
          </div>

          {!canTouch && (
            <button
              type="button"
              className="key-arrow-btn"
              onClick={() => onStepKeyTool(1, { visibleTools })}
              aria-label="Next tool"
              title="Next tool"
            >
              <XeroIcon emoji="▶️" size={13} />
            </button>
          )}
        </div>
      </div>

      {mode === 'transform' && (
        <div
          className={`transform-bar hud-interactive ${dockOpen ? 'with-dock' : ''} ${
            transformCollision?.blocked ? 'is-colliding' : ''
          }`}
          role="region"
          aria-label="Scale and transform art piece"
        >
          <div className="transform-bar-top">
            <span className="transform-bar-title">
              {placedCatalogItem?.previewImageUrl ? (
                <img
                  src={placedCatalogItem.previewImageUrl}
                  alt={placedCatalogItem.title}
                  className="transform-model-preview-thumb"
                  data-testid="transform-model-preview-thumb"
                />
              ) : (
                <XeroIcon emoji="📐" size={14} />
              )}
              <span className="transform-bar-title-text">
                {placedCatalogItem
                  ? `Preview & Place: ${placedCatalogItem.title}`
                  : `Lock & Scale (${voxelsLength})`}
              </span>
            </span>
            <div className="transform-bar-top-actions">
              {placedCatalogItem && typeof onRemoveCatalogItem === 'function' && (
                <button
                  type="button"
                  className="transform-chip-btn is-danger"
                  data-testid="transform-remove-catalog-btn"
                  onClick={onRemoveCatalogItem}
                  title="Remove staged 3D model"
                  aria-label="Remove staged 3D model"
                >
                  <XeroIcon emoji="🗑️" size={11} />
                </button>
              )}
              <button
                type="button"
                className="transform-done-btn"
                onClick={onToggleTransformLock}
                title={placedCatalogItem ? 'Confirm 3D model placement' : 'Confirm placement & return to drawing mode'}
              >
                <XeroIcon emoji="✅" size={14} />
                <span>{placedCatalogItem ? 'Done' : 'Draw'}</span>
              </button>
            </div>
          </div>

          {transformCollision?.blocked && (
            <div
              className="transform-collision-warning"
              data-testid="transform-collision-warning"
              role="alert"
            >
              <XeroIcon emoji="⚠️" size={12} />
              <span>
                Overlaps &ldquo;{transformCollision.title || 'existing art'}&rdquo; — move to an open
                spot
              </span>
              {typeof onAutoFitPlacement === 'function' && (
                <button
                  type="button"
                  className="transform-chip-btn"
                  data-testid="ar-autofit-spot-btn"
                  onClick={onAutoFitPlacement}
                  style={{
                    marginLeft: 'auto',
                    background: 'rgba(0, 245, 212, 0.2)',
                    borderColor: 'rgba(0, 245, 212, 0.65)',
                    color: '#a7ffef',
                    whiteSpace: 'nowrap'
                  }}
                >
                  ✨ Auto-Fit Spot
                </button>
              )}
            </div>
          )}

          <div className="transform-nudge-row">
            <button
              type="button"
              className="transform-chip-btn"
              data-testid="transform-nudge-x-minus"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetX: Number((p.offsetX - 0.15).toFixed(2)) }))
              }
              title="Move left (-X)"
            >
              -X
            </button>
            <button
              type="button"
              className="transform-chip-btn"
              data-testid="transform-nudge-x-plus"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetX: Number((p.offsetX + 0.15).toFixed(2)) }))
              }
              title="Move right (+X)"
            >
              +X
            </button>
            <button
              type="button"
              className="transform-chip-btn"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetY: Number((p.offsetY - 0.1).toFixed(2)) }))
              }
              title={`Lower art (-${formatSmallStepLength(0.1, unitSystem, { compact: true })})`}
            >
              -Y
            </button>
            <button
              type="button"
              className="transform-chip-btn"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetY: Number((p.offsetY + 0.1).toFixed(2)) }))
              }
              title={`Raise art (+${formatSmallStepLength(0.1, unitSystem, { compact: true })})`}
            >
              +Y
            </button>
            <button
              type="button"
              className="transform-chip-btn"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetZ: Number((p.offsetZ + 0.15).toFixed(2)) }))
              }
              title="Bring closer"
            >
              Near
            </button>
            <button
              type="button"
              className="transform-chip-btn"
              onClick={() =>
                onSetArtTransform((p) => ({ ...p, offsetZ: Number((p.offsetZ - 0.15).toFixed(2)) }))
              }
              title="Push further"
            >
              Far
            </button>
            {placedCatalogItem && typeof onRecenterCatalogHere === 'function' && (
              <button
                type="button"
                className="transform-chip-btn is-recenter"
                data-testid="transform-recenter-here-btn"
                onClick={onRecenterCatalogHere}
                title="Bring 3D model to your current spot"
              >
                <XeroIcon emoji="📍" size={11} /> Here
              </button>
            )}
            <button
              type="button"
              className="transform-chip-btn"
              onClick={() =>
                onSetArtTransform({
                  scale: 1,
                  rotXDeg: 0,
                  rotYDeg: 0,
                  rotZDeg: 0,
                  offsetX: 0,
                  offsetY: 0,
                  offsetZ: 0
                })
              }
              title="Reset transform"
            >
              Reset
            </button>
          </div>

          <div className="transform-gesture-banner" data-testid="transform-gesture-banner">
            Drag 3D bars · 2-finger ↕ Z-pivot · 2-finger ↔ rotate · pinch scale
          </div>

          <div className="transform-sliders is-four-grid">
            <label className="transform-slider-field">
              <span>
                <XeroIcon emoji="🔍" size={12} /> {artTransform.scale.toFixed(2)}x
              </span>
              <input
                type="range"
                min={0.25}
                max={placedCatalogItem ? 2.5 : 2}
                step={0.05}
                value={artTransform.scale}
                onChange={(e) =>
                  onSetArtTransform((p) => ({ ...p, scale: Number(e.target.value) }))
                }
                data-testid="transform-scale-slider"
                aria-label="Scale sculpture"
              />
            </label>

            <label className="transform-slider-field">
              <span>
                <XeroIcon emoji="🔄" size={12} /> Y {artTransform.rotYDeg || 0}°
              </span>
              <input
                type="range"
                min={-180}
                max={180}
                step={2}
                value={artTransform.rotYDeg || 0}
                onChange={(e) =>
                  onSetArtTransform((p) => ({ ...p, rotYDeg: Number(e.target.value) }))
                }
                data-testid="transform-roty-slider"
                aria-label="Rotate sculpture Y axis"
              />
            </label>

            <label className="transform-slider-field">
              <span>
                <XeroIcon emoji="↕️" size={12} /> X {artTransform.rotXDeg || 0}°
              </span>
              <input
                type="range"
                min={-180}
                max={180}
                step={2}
                value={artTransform.rotXDeg || 0}
                onChange={(e) =>
                  onSetArtTransform((p) => ({ ...p, rotXDeg: Number(e.target.value) }))
                }
                data-testid="transform-rotx-slider"
                aria-label="Rotate sculpture X axis"
              />
            </label>

            <label className="transform-slider-field">
              <span>
                <XeroIcon emoji="🌀" size={12} /> Z {artTransform.rotZDeg || 0}°
              </span>
              <input
                type="range"
                min={-180}
                max={180}
                step={2}
                value={artTransform.rotZDeg || 0}
                onChange={(e) =>
                  onSetArtTransform((p) => ({ ...p, rotZDeg: Number(e.target.value) }))
                }
                data-testid="transform-rotz-slider"
                aria-label="Rotate sculpture Z axis"
              />
            </label>
          </div>
        </div>
      )}
    </>
  );
}
