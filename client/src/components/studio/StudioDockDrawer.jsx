import React, { useEffect, useRef } from 'react';
import {
  formatBlockSizeLabel,
  getBlockSizePresetsForTool,
  MAX_SPRAYCAN_PX,
  MIN_SPRAYCAN_PX,
  normalizeBlockScale,
  normalizeSpraycanSizes,
  SPRAYCAN_PIXEL_PRESETS,
  STANDARD_COLOR_PRESETS
} from '../../../../shared/voxelStroke.mjs';
import { formatShortLength, useMeasurementUnits } from '../../utils/measurementUnits.js';
import InfoTip from '../InfoTip.jsx';
import XeroIcon from '../XeroIcon.jsx';

const REACH_PRESETS = [0.8, 1.2, 1.8, 2.4, 3.0];

/**
 * Paint & Brush Kit Palette (Block Size, Preset Colors, Finish & Reach).
 * Tool selection (Brush, Pencil, Stack, Eraser, etc.) lives exclusively in the
 * bottom-center swipe menu (ToolCarouselBar). When open, this palette floats
 * cleanly above the center tool button so the selected tool remains visible,
 * and clicking/tapping anywhere off the kit minimizes it back to its icon.
 */
export default function StudioDockDrawer({
  dockOpen,
  onToggleDock,
  onCloseDock = null,
  tool,
  onOpenBrushGuide = null,
  blockSize = 1,
  setBlockSize = null,
  spraycanStartPx = 1,
  setSpraycanStartPx = null,
  spraycanEndPx = 6,
  setSpraycanEndPx = null,
  color,
  setColor,
  material,
  setMaterial,
  reachMeters,
  setReachMeters
}) {
  const { unitSystem } = useMeasurementUnits();
  const toggleBtnRef = useRef(null);
  const popoverRef = useRef(null);

  useEffect(() => {
    if (!dockOpen) return undefined;
    let dismissed = false;
    const closeKit = () => {
      if (dismissed) return;
      dismissed = true;
      if (onCloseDock) {
        onCloseDock();
      } else {
        onToggleDock?.();
      }
    };
    const handleOutsideInteraction = (ev) => {
      const target = ev.target;
      if (
        (popoverRef.current && popoverRef.current.contains(target)) ||
        (toggleBtnRef.current && toggleBtnRef.current.contains(target)) ||
        target?.closest?.('[data-infotip-portaled="true"]')
      ) {
        return;
      }
      closeKit();
    };
    const handleKeyDown = (ev) => {
      if (ev.key === 'Escape') {
        if (document.querySelector('[data-infotip-portaled="true"]')) return;
        closeKit();
      }
    };
    document.addEventListener('pointerdown', handleOutsideInteraction, true);
    document.addEventListener('mousedown', handleOutsideInteraction, true);
    document.addEventListener('click', handleOutsideInteraction, true);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('pointerdown', handleOutsideInteraction, true);
      document.removeEventListener('mousedown', handleOutsideInteraction, true);
      document.removeEventListener('click', handleOutsideInteraction, true);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [dockOpen, onCloseDock, onToggleDock]);

  const isPencilLike = tool === 'pencil' || tool === 'pen';
  const isSpraycan = tool === 'spraycan';
  const sizePresets = getBlockSizePresetsForTool(tool);
  const rawScale = normalizeBlockScale(blockSize);
  const activeScale = isPencilLike ? rawScale : Math.min(2, rawScale);
  const activeSizePreset = sizePresets.find((p) => Math.abs(p.scale - activeScale) < 0.05) || {
    id: 'custom',
    label: formatBlockSizeLabel(activeScale),
    scale: activeScale,
    hint: `Custom · ${formatBlockSizeLabel(activeScale)}`
  };
  const spraySizes = normalizeSpraycanSizes(spraycanStartPx, spraycanEndPx);
  const fabSizeTag = isSpraycan ? `${spraySizes.smallPx}-${spraySizes.bigPx}` : activeSizePreset.label;
  const activeToolHint =
    tool === 'erase'
      ? 'Eraser active below · tap or hold blocks to erase'
      : isSpraycan
      ? '3D calligraphy taper · hold center circle (small → big)'
      : isPencilLike
      ? 'Pencil locked to 1 plane · tap center lock icon to attach on any face'
      : tool === 'stack'
      ? 'Stack active below · hold to stack onto block faces'
      : 'Brush active below · hold & sweep like a spray can';

  const handleMinimize = () => {
    if (onCloseDock) {
      onCloseDock();
    } else {
      onToggleDock?.();
    }
  };

  return (
    <>
      <button
        ref={toggleBtnRef}
        type="button"
        className={`floating-tools-toggle palette-fab-btn ${dockOpen ? 'is-open' : ''}`}
        data-testid="palette-options-toggle"
        onClick={onToggleDock}
        aria-expanded={dockOpen}
        aria-label={dockOpen ? 'Minimize paint and brush kit' : 'Open paint and brush kit'}
        title={`Paint & Brush Kit · Size ${activeSizePreset.label} · Color ${color}`}
      >
        {dockOpen ? (
          <XeroIcon emoji="✖️" size={18} />
        ) : (
          <>
            <XeroIcon emoji="🎨" size={22} />
            <span
              className="palette-fab-color-dot"
              style={{ backgroundColor: color }}
              aria-hidden="true"
            />
            <span className="palette-fab-size-tag" aria-hidden="true">
              {fabSizeTag}
            </span>
          </>
        )}
      </button>

      {dockOpen && (
        <div
          ref={popoverRef}
          className="brush-options-popover hud-interactive"
          data-testid="brush-options-popup"
          role="dialog"
          aria-label="Paint and Brush Kit"
        >
          <div className="brush-opt-header">
            <div className="brush-opt-title-group">
              <span className="brush-opt-title">
                <XeroIcon emoji="🎨" size={13} />{' '}
                {isSpraycan ? 'Spraycan Kit' : 'Paint & Brush Kit'}
                {isSpraycan && (
                  <span
                    className="tool-experimental-badge"
                    data-testid="dock-spraycan-experimental-badge"
                  >
                    Experimental
                  </span>
                )}
              </span>
              <span className="brush-opt-mode-hint">{activeToolHint}</span>
            </div>
            <div className="brush-opt-header-actions">
              {tool === 'pencil' && (
                <InfoTip title="Single-Plane Pencil" mode="popover" align="right">
                  <strong>Pencil</strong> keeps every pixel strictly on your selected plane (floor,
                  wall, ledge, or sculpture face) and supports blocks up to <strong>10×</strong>.
                  Tap the locked center circle anytime to unlock, aim at any of a block&apos;s 6
                  preview faces (or a new surface), and tap or hold to draw on that plane only.
                </InfoTip>
              )}
              {tool === 'brush' && onOpenBrushGuide && (
                <button
                  type="button"
                  className="brush-opt-help-btn"
                  data-testid="palette-brush-guide-btn"
                  aria-label="How to use Spray Brush"
                  title="How to use Spray Brush"
                  onClick={onOpenBrushGuide}
                >
                  ?
                </button>
              )}
              <button
                type="button"
                className="brush-opt-min-btn"
                data-testid="palette-minimize-btn"
                aria-label="Minimize paint and brush kit"
                title="Minimize to icon"
                onClick={handleMinimize}
              >
                <XeroIcon emoji="➖" size={11} />
              </button>
            </div>
          </div>

          {/* Block Size Selector (up to 10× for Pencil) or Dual Calligraphy Pixel Sizes (Spraycan) */}
          {isSpraycan ? (
            <div className="brush-opt-section" data-testid="spraycan-size-controls">
              <div className="brush-opt-label-row">
                <span>Calligraphy Taper</span>
                <strong className="mono" data-testid="spraycan-taper-summary">
                  {spraySizes.smallPx}px → {spraySizes.bigPx}px
                </strong>
              </div>
              <div className="spraycan-taper-visual" aria-hidden="true">
                <svg viewBox="0 0 200 26" preserveAspectRatio="none">
                  <polygon
                    points={`4,${13 - Math.max(1.2, spraySizes.smallPx * 0.9)} 196,${
                      13 - Math.max(1.8, spraySizes.bigPx * 0.95)
                    } 196,${13 + Math.max(1.8, spraySizes.bigPx * 0.95)} 4,${
                      13 + Math.max(1.2, spraySizes.smallPx * 0.9)
                    }`}
                    fill={color || '#00f5d4'}
                    fillOpacity="0.82"
                  />
                </svg>
              </div>
              <div className="spraycan-dual-size-row">
                <label className="spraycan-size-field">
                  <span className="brush-opt-mini-label">
                    Start Size <strong className="mono">{spraySizes.startPx}px</strong>
                  </span>
                  <input
                    type="range"
                    min={MIN_SPRAYCAN_PX}
                    max={MAX_SPRAYCAN_PX}
                    step={1}
                    value={spraySizes.startPx}
                    data-testid="spraycan-start-px-slider"
                    aria-label="Spraycan start pixel size"
                    onChange={(e) => setSpraycanStartPx?.(Number(e.target.value))}
                  />
                  <div className="spraycan-px-chips" role="group" aria-label="Start pixel presets">
                    {SPRAYCAN_PIXEL_PRESETS.slice(0, 5).map((px) => (
                      <button
                        key={`s-${px}`}
                        type="button"
                        className={`brush-mini-pill spraycan-px-chip ${
                          spraySizes.startPx === px ? 'active' : ''
                        }`}
                        data-testid={`spraycan-start-px-${px}`}
                        onClick={() => setSpraycanStartPx?.(px)}
                      >
                        {px}
                      </button>
                    ))}
                  </div>
                </label>
                <label className="spraycan-size-field">
                  <span className="brush-opt-mini-label">
                    End Size <strong className="mono">{spraySizes.endPx}px</strong>
                  </span>
                  <input
                    type="range"
                    min={MIN_SPRAYCAN_PX}
                    max={MAX_SPRAYCAN_PX}
                    step={1}
                    value={spraySizes.endPx}
                    data-testid="spraycan-end-px-slider"
                    aria-label="Spraycan end pixel size"
                    onChange={(e) => setSpraycanEndPx?.(Number(e.target.value))}
                  />
                  <div className="spraycan-px-chips" role="group" aria-label="End pixel presets">
                    {SPRAYCAN_PIXEL_PRESETS.slice(3).map((px) => (
                      <button
                        key={`e-${px}`}
                        type="button"
                        className={`brush-mini-pill spraycan-px-chip ${
                          spraySizes.endPx === px ? 'active' : ''
                        }`}
                        data-testid={`spraycan-end-px-${px}`}
                        onClick={() => setSpraycanEndPx?.(px)}
                      >
                        {px}
                      </button>
                    ))}
                  </div>
                </label>
              </div>
            </div>
          ) : (
            <div className="brush-opt-section">
              <div className="brush-opt-label-row">
                <span>Block Size</span>
                <strong className="mono">{activeSizePreset.hint}</strong>
              </div>
              <div
                className={`brush-size-grid ${isPencilLike ? 'is-pencil-extended' : ''}`.trim()}
                role="group"
                aria-label="Block size presets"
              >
                {sizePresets.map((preset) => {
                  const isSelected = Math.abs(preset.scale - activeScale) < 0.05;
                  const boxPx = Math.min(22, Math.round(7 + Math.sqrt(preset.scale) * 4.8));
                  return (
                    <button
                      key={preset.id}
                      type="button"
                      className={`brush-size-pill ${isSelected ? 'active' : ''}`}
                      data-testid={`block-size-${preset.id}`}
                      aria-pressed={isSelected}
                      title={preset.hint}
                      onClick={() => setBlockSize?.(preset.scale)}
                    >
                      <span
                        className="brush-size-cube"
                        style={{ width: boxPx, height: boxPx, backgroundColor: color }}
                        aria-hidden="true"
                      />
                      <span className="brush-size-label">{preset.label}</span>
                      <span className="brush-size-scale">{preset.scale}×</span>
                    </button>
                  );
                })}
              </div>
              {isPencilLike && (
                <label className="pencil-size-slider-row">
                  <span className="brush-opt-mini-label mono">0.5×</span>
                  <input
                    type="range"
                    min={0.5}
                    max={10}
                    step={0.5}
                    value={Math.max(0.5, Math.min(10, activeScale))}
                    data-testid="pencil-block-size-slider"
                    aria-label="Pencil block size multiplier up to 10x"
                    onChange={(e) => setBlockSize?.(Number(e.target.value))}
                  />
                  <span className="brush-opt-mini-label mono">10×</span>
                </label>
              )}
            </div>
          )}

          {/* Standard Preset Colors */}
          <div className="brush-opt-section">
            <div className="brush-opt-label-row">
              <span>Preset Colors</span>
              <span className="mono">{color}</span>
            </div>
            <div className="brush-color-grid" role="group" aria-label="Standard preset colors">
              {STANDARD_COLOR_PRESETS.map((preset) => {
                const isSelected = String(color || '').toLowerCase() === preset.hex.toLowerCase();
                return (
                  <button
                    key={preset.hex}
                    type="button"
                    className={`swatch brush-color-swatch ${isSelected ? 'active' : ''}`}
                    style={{ backgroundColor: preset.hex }}
                    aria-label={`Color ${preset.name}`}
                    aria-pressed={isSelected}
                    title={`${preset.name} (${preset.hex})`}
                    onClick={() => setColor?.(preset.hex)}
                  />
                );
              })}
            </div>
          </div>

          {/* Finish & Reach */}
          <div className="brush-opt-footer-grid">
            <div className="brush-opt-mini-group">
              <span className="brush-opt-mini-label">Finish</span>
              <div className="brush-opt-pill-row">
                {[
                  { id: 'matte', emoji: '🎨', label: 'Matte' },
                  { id: 'neon', emoji: '✨', label: 'Neon' },
                  { id: 'glass', emoji: '🧊', label: 'Glass' }
                ].map((fin) => (
                  <button
                    key={fin.id}
                    type="button"
                    className={`brush-mini-pill ${material === fin.id ? 'active' : ''}`}
                    aria-pressed={material === fin.id}
                    onClick={() => setMaterial?.(fin.id)}
                  >
                    <XeroIcon emoji={fin.emoji} size={12} /> {fin.label}
                  </button>
                ))}
              </div>
            </div>

            <div className="brush-opt-mini-group">
              <span className="brush-opt-mini-label">
                Reach ({formatShortLength(reachMeters, unitSystem, { decimals: 1, compact: true })})
              </span>
              <div className="brush-opt-pill-row">
                {REACH_PRESETS.map((r) => (
                  <button
                    key={r}
                    type="button"
                    className={`brush-mini-pill ${Math.abs(Number(reachMeters) - r) < 0.15 ? 'active' : ''}`}
                    aria-pressed={Math.abs(Number(reachMeters) - r) < 0.15}
                    onClick={() => setReachMeters?.(r)}
                  >
                    {formatShortLength(r, unitSystem, { decimals: 1, compact: true })}
                  </button>
                ))}
              </div>
            </div>
          </div>
        </div>
      )}
    </>
  );
}
