import React from 'react';
import { SnapshotCameraIcon } from '../SnapshotActionIcons.jsx';
import XeroIcon from '../XeroIcon.jsx';
import SpraycanIcon from './SpraycanIcon.jsx';

const TOOL_META = {
  brush: { emoji: '🖌️', label: 'Brush' },
  pencil: { emoji: '✏️', label: 'Pencil' },
  spraycan: { emoji: '💨', label: 'Spray', experimental: true },
  erase: { emoji: '🧽', label: 'Erase' },
  transform: { emoji: '✅', label: 'Scale' },
  stack: { emoji: '🧱', label: 'Stack' },
  search: { emoji: '🔍', label: '3D Items' },
  undo: { emoji: '↩️', label: 'Undo' },
  clear: { emoji: '🗑️', label: 'Clear' },
  recenter: { emoji: '🧭', label: 'Aim' },
  drafts: { emoji: '💾', label: 'Drafts' },
  publish: { emoji: '🚀', label: 'Publish' }
};

export function resolveToggleToolMeta(toolId) {
  const clean = String(toolId || '').trim().toLowerCase();
  if (clean && clean !== 'preview' && TOOL_META[clean]) {
    return { id: clean, ...TOOL_META[clean] };
  }
  return { id: 'brush', ...TOOL_META.brush };
}

/**
 * Prominent right-edge 2-button AR mode switch so users always see clearly whether
 * they are in Review mode or using their currently selected tool, and can toggle
 * between them with a single thumb tap.
 */
export default function ARModeSwitchToggle({
  mode = 'draw',
  selectedToolId = 'brush',
  showSnapshotMode = false,
  onSelectTool,
  onSelectReview,
  onSelectSnapshot = null
}) {
  const isReview = mode === 'preview';
  const isSnapshot = Boolean(showSnapshotMode && mode === 'snapshot');
  const isTool = !isReview && !isSnapshot;
  const toolMeta = resolveToggleToolMeta(selectedToolId);

  return (
    <div
      className={`ar-mode-switch-toggle${
        isSnapshot ? ' is-snapshot-active' : isReview ? ' is-review-active' : ' is-tool-active'
      }${showSnapshotMode ? ' has-snapshot' : ''}`}
      data-testid="ar-mode-switch-toggle"
      data-active-state={isSnapshot ? 'snapshot' : isReview ? 'review' : toolMeta.id}
      role="group"
      aria-label="AR mode switch"
    >
      <button
        type="button"
        className={`ar-mode-switch-btn ar-mode-switch-btn--tool${isTool ? ' is-active' : ''}`}
        data-testid="ar-mode-toggle-tool"
        data-tool-id={toolMeta.id}
        aria-pressed={isTool}
        title={`Switch to ${toolMeta.label}`}
        onClick={(e) => {
          e.stopPropagation();
          onSelectTool?.(toolMeta.id);
        }}
      >
        <span className="ar-mode-switch-icon" aria-hidden="true">
          {toolMeta.id === 'spraycan' ? (
            <SpraycanIcon size={24} />
          ) : (
            <XeroIcon emoji={toolMeta.emoji} size={24} />
          )}
        </span>
        <span className="ar-mode-switch-label">{toolMeta.label}</span>
      </button>

      <div className="ar-mode-switch-divider" aria-hidden="true" />

      <button
        type="button"
        className={`ar-mode-switch-btn ar-mode-switch-btn--review${isReview ? ' is-active' : ''}`}
        data-testid="ar-mode-toggle-review"
        aria-pressed={isReview}
        title="Switch to Review mode"
        onClick={(e) => {
          e.stopPropagation();
          onSelectReview?.();
        }}
      >
        <span className="ar-mode-switch-icon" aria-hidden="true">
          <XeroIcon emoji="👁️" size={24} />
        </span>
        <span className="ar-mode-switch-label">Review</span>
      </button>

      {showSnapshotMode && (
        <>
          <div className="ar-mode-switch-divider" aria-hidden="true" />
          <button
            type="button"
            className={`ar-mode-switch-btn ar-mode-switch-btn--snapshot${
              isSnapshot ? ' is-active' : ''
            }`}
            data-testid="ar-mode-toggle-snapshot"
            aria-pressed={isSnapshot}
            title="Camera Snapshot Mode — hold still 2s facing a land or model"
            onClick={(e) => {
              e.stopPropagation();
              onSelectSnapshot?.();
            }}
          >
            <span className="ar-mode-switch-icon" aria-hidden="true">
              <SnapshotCameraIcon size={21} />
            </span>
            <span className="ar-mode-switch-label">Snap</span>
          </button>
        </>
      )}
    </div>
  );
}
