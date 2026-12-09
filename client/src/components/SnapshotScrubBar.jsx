import React, { useCallback, useEffect, useRef, useState } from 'react';
import { CAMERA_SNAPSHOT_POLICY } from '../../../shared/constants.mjs';
import { reorderArrayMove } from '../utils/snapshotImageComposer.js';
import InfoTip from './InfoTip.jsx';
import SnapshotInfoTipContent from './SnapshotInfoTipContent.jsx';
import XeroIcon from './XeroIcon.jsx';

export const SNAPSHOT_MANAGE_HOLD_MS = 420;
const HOLD_CANCEL_MOVE_PX = 12;

/**
 * Profile Camera Snapshot Scrub Bar:
 *  - Horizontal strip of preview icons with an "i" InfoTip explaining saving & minting
 *  - Tapping a preview icon opens the full-bleed Snapshot Popup Viewer
 *  - Holding down (~420ms) anywhere on the scrub bar enters Manage Mode:
 *      * Preview icons gently rotate/jiggle to show they are loose and manageable
 *      * Each item shows a small ❌ emoji on the top-right to delete
 *      * Each item can be reordered via drag-and-drop OR quick ‹ / › controls
 *      * Clicking/tapping off the scrub bar (or pressing Escape) exits Manage Mode cleanly
 */
export default function SnapshotScrubBar({
  snapshots = [],
  snapshotStatus = null,
  isOwner = false,
  onSelectSnapshot = null,
  onReorderSnapshots = null,
  onDeleteSnapshot = null
}) {
  const [manageMode, setManageMode] = useState(false);
  const [draggingId, setDraggingId] = useState('');
  const [deletingId, setDeletingId] = useState('');
  const [localOrder, setLocalOrder] = useState(snapshots);

  const rootRef = useRef(null);
  const itemRefs = useRef(new Map());
  const holdTimerRef = useRef(null);
  const holdStartRef = useRef({ x: 0, y: 0, pointerId: null });
  const suppressNextClickRef = useRef(false);
  const dragStateRef = useRef({ active: false, snapshotId: '', pointerId: null, changed: false });
  const localOrderRef = useRef(localOrder);
  localOrderRef.current = localOrder;

  useEffect(() => {
    if (!dragStateRef.current.active) {
      setLocalOrder(Array.isArray(snapshots) ? snapshots : []);
    }
  }, [snapshots]);

  // Auto-exit manage mode if all items are deleted
  useEffect(() => {
    if (manageMode && localOrder.length === 0) {
      setManageMode(false);
    }
  }, [manageMode, localOrder.length]);

  // Click off scrub bar (or Escape) exits Manage Mode cleanly without closing ProfileModal
  useEffect(() => {
    if (!manageMode) return undefined;

    const handleOutsidePointerDown = (e) => {
      if (rootRef.current && rootRef.current.contains(e.target)) return;
      if (e.target?.closest?.('[data-infotip-portaled="true"]')) return;
      suppressNextClickRef.current = false;
      setManageMode(false);
      setDraggingId('');
      dragStateRef.current = { active: false, snapshotId: '', pointerId: null, changed: false };
    };

    const handleKeyDown = (e) => {
      if (e.key === 'Escape') {
        if (document.querySelector('[data-infotip-portaled="true"]')) return;
        e.preventDefault();
        e.stopPropagation();
        suppressNextClickRef.current = false;
        setManageMode(false);
        setDraggingId('');
        dragStateRef.current = { active: false, snapshotId: '', pointerId: null, changed: false };
      }
    };

    document.addEventListener('pointerdown', handleOutsidePointerDown, true);
    window.addEventListener('keydown', handleKeyDown, true);
    return () => {
      document.removeEventListener('pointerdown', handleOutsidePointerDown, true);
      window.removeEventListener('keydown', handleKeyDown, true);
    };
  }, [manageMode]);

  useEffect(() => {
    return () => {
      if (holdTimerRef.current) clearTimeout(holdTimerRef.current);
    };
  }, []);

  const clearHoldTimer = useCallback(() => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  }, []);

  const enterManageMode = useCallback(() => {
    if (!isOwner || localOrderRef.current.length === 0) return;
    suppressNextClickRef.current = true;
    setTimeout(() => {
      suppressNextClickRef.current = false;
    }, 350);
    setManageMode(true);
    try {
      if (typeof navigator !== 'undefined' && typeof navigator.vibrate === 'function') {
        navigator.vibrate(14);
      }
    } catch {
      // ignore on unsupported devices
    }
  }, [isOwner]);

  const commitOrder = useCallback(
    (nextList) => {
      setLocalOrder(nextList);
      if (typeof onReorderSnapshots === 'function') {
        onReorderSnapshots(
          nextList.map((s) => s.id),
          nextList
        );
      }
    },
    [onReorderSnapshots]
  );

  const handleTrackPointerDown = (e) => {
    if (!isOwner || manageMode || localOrder.length === 0) return;
    if (e.button !== undefined && e.button !== 0) return;
    if (e.target?.closest?.('.info-tip-wrap, button[data-no-hold="1"]')) return;
    clearHoldTimer();
    holdStartRef.current = { x: e.clientX, y: e.clientY, pointerId: e.pointerId };
    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      enterManageMode();
    }, SNAPSHOT_MANAGE_HOLD_MS);
  };

  const handleTrackPointerMove = (e) => {
    if (holdTimerRef.current) {
      const dx = Math.abs(e.clientX - holdStartRef.current.x);
      const dy = Math.abs(e.clientY - holdStartRef.current.y);
      if (dx > HOLD_CANCEL_MOVE_PX || dy > HOLD_CANCEL_MOVE_PX) {
        clearHoldTimer();
      }
    }

    const drag = dragStateRef.current;
    if (!manageMode || !drag.active || !drag.snapshotId) return;

    const list = localOrderRef.current;
    const fromIdx = list.findIndex((s) => s.id === drag.snapshotId);
    if (fromIdx < 0) return;

    let targetIdx = fromIdx;
    for (let i = 0; i < list.length; i += 1) {
      const el = itemRefs.current.get(list[i].id);
      if (!el) continue;
      const rect = el.getBoundingClientRect();
      const midX = rect.left + rect.width / 2;
      if (i < fromIdx && e.clientX < midX) {
        targetIdx = i;
        break;
      }
      if (i > fromIdx && e.clientX > midX) {
        targetIdx = i;
      }
    }

    if (targetIdx !== fromIdx) {
      const reordered = reorderArrayMove(list, fromIdx, targetIdx);
      drag.changed = true;
      setLocalOrder(reordered);
    }
  };

  const finishDrag = useCallback(() => {
    clearHoldTimer();
    const drag = dragStateRef.current;
    if (!drag.active) return;
    const shouldCommit = drag.changed;
    dragStateRef.current = { active: false, snapshotId: '', pointerId: null, changed: false };
    setDraggingId('');
    if (shouldCommit) {
      commitOrder(localOrderRef.current);
    }
  }, [clearHoldTimer, commitOrder]);

  const handleItemPointerDown = (e, snap) => {
    if (!isOwner) return;
    if (!manageMode) return;
    if (e.target?.closest?.('[data-testid="snapshot-manage-delete-btn"], [data-reorder-step="1"]')) {
      return;
    }
    e.stopPropagation();
    dragStateRef.current = {
      active: true,
      snapshotId: snap.id,
      pointerId: e.pointerId,
      changed: false
    };
    setDraggingId(snap.id);
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore if capture unsupported
    }
  };

  const handleMoveStep = (e, index, delta) => {
    e.stopPropagation();
    const nextIdx = index + delta;
    if (nextIdx < 0 || nextIdx >= localOrder.length) return;
    const nextList = reorderArrayMove(localOrder, index, nextIdx);
    commitOrder(nextList);
  };

  const handleDeleteClick = async (e, snap) => {
    e.stopPropagation();
    if (!onDeleteSnapshot || deletingId) return;
    setDeletingId(snap.id);
    try {
      await onDeleteSnapshot(snap);
    } finally {
      setDeletingId('');
    }
  };

  const handleTileClick = (snap) => {
    if (suppressNextClickRef.current) {
      suppressNextClickRef.current = false;
      return;
    }
    if (manageMode) return;
    onSelectSnapshot?.(snap);
  };

  const maxMints = Number(
    snapshotStatus?.maxAutoMints || CAMERA_SNAPSHOT_POLICY.maxAutoMintsPerAccount
  );
  const usedMints = Math.max(0, Number(snapshotStatus?.autoMintCount || 0));

  return (
    <section
      ref={rootRef}
      className={`card snapshot-scrub-section ${manageMode ? 'is-manage-mode' : ''}`}
      data-testid="snapshot-scrub-section"
      data-manage-mode={manageMode ? 'true' : 'false'}
      aria-label="Camera Snapshots"
      onContextMenu={(e) => {
        if (isOwner) e.preventDefault();
      }}
    >
      <div className="snapshot-scrub-header">
        <div className="snapshot-scrub-title-row">
          <span className="snapshot-scrub-title">
            <XeroIcon emoji="📸" size={14} /> Camera Snapshots
          </span>
          <span className="snapshot-scrub-count mono" data-testid="snapshot-scrub-count">
            {localOrder.length}
          </span>
          <span data-testid="snapshot-scrub-info">
            <InfoTip title="How Camera Snapshots & Minting Work" mode="inline">
              <SnapshotInfoTipContent snapshotStatus={snapshotStatus} />
            </InfoTip>
          </span>
        </div>

        <div className="snapshot-scrub-header-right">
          {isOwner && (
            <span className="snapshot-scrub-quota mono" data-testid="snapshot-scrub-quota">
              {usedMints}/{maxMints} NFTs
            </span>
          )}
        </div>
      </div>

      {manageMode && (
        <div className="snapshot-manage-banner" data-testid="snapshot-manage-banner" role="status">
          <span>Drag or use arrows to reorder · Tap ❌ to delete · Tap outside to finish</span>
        </div>
      )}

      {localOrder.length === 0 ? (
        <div className="snapshot-scrub-empty" data-testid="snapshot-scrub-empty">
          {isOwner
            ? `Hold still 2s in Camera Snapshot Mode facing any Land or 3D Model to auto-capture & mint up to ${maxMints} snapshot NFTs.`
            : 'No camera snapshots yet.'}
        </div>
      ) : (
        <div
          className={`snapshot-scrub-track ${manageMode ? 'is-manage-mode' : ''}`}
          data-testid="snapshot-scrub-track"
          role="list"
          aria-label="Camera snapshot preview icons"
          onPointerDown={handleTrackPointerDown}
          onPointerMove={handleTrackPointerMove}
          onPointerUp={finishDrag}
          onPointerCancel={finishDrag}
        >
          {localOrder.map((snap, idx) => {
            const isDragging = draggingId === snap.id;
            const isDeleting = deletingId === snap.id;
            const tiltPhase = idx % 3;
            const label = snap.modelName
              ? `${snap.modelName} at ${snap.landName || 'Land'}`
              : snap.landName || 'Camera Snapshot';
            return (
              <div
                key={snap.id}
                ref={(el) => {
                  if (el) itemRefs.current.set(snap.id, el);
                  else itemRefs.current.delete(snap.id);
                }}
                role="listitem"
                className={`snapshot-scrub-item ${manageMode ? 'is-managing' : ''} ${
                  isDragging ? 'is-dragging' : ''
                } tilt-phase-${tiltPhase}`}
                data-testid="snapshot-scrub-item"
                data-snapshot-id={snap.id}
                data-order-index={idx}
                data-managing={manageMode ? 'true' : 'false'}
                onPointerDown={(e) => handleItemPointerDown(e, snap)}
              >
                <button
                  type="button"
                  className="snapshot-scrub-thumb-btn"
                  data-testid="snapshot-scrub-thumb-btn"
                  aria-label={manageMode ? `Drag to reorder ${label}` : `Open snapshot: ${label}`}
                  onClick={() => handleTileClick(snap)}
                >
                  <img
                    src={snap.thumbUrl || snap.imageUrl}
                    alt={label}
                    className="snapshot-scrub-thumb-img"
                    draggable={false}
                    loading="lazy"
                  />
                  {snap.nft?.autoMinted && !manageMode && (
                    <span className="snapshot-scrub-nft-dot" title="Auto-minted NFT" aria-hidden="true" />
                  )}
                </button>

                {manageMode && isOwner && (
                  <>
                    {/* Small ❌ emoji on the top right of each icon to delete */}
                    <button
                      type="button"
                      className="snapshot-manage-delete-btn"
                      data-testid="snapshot-manage-delete-btn"
                      data-no-hold="1"
                      aria-label={`Delete snapshot ${label}`}
                      title="Delete snapshot"
                      disabled={isDeleting}
                      onPointerDown={(e) => e.stopPropagation()}
                      onClick={(e) => handleDeleteClick(e, snap)}
                    >
                      <XeroIcon emoji="❌" size={11} />
                    </button>

                    {/* Quick left/right reorder controls for one-handed mobile & keyboard precision */}
                    {localOrder.length > 1 && (
                      <div
                        className="snapshot-manage-reorder-bar"
                        onPointerDown={(e) => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          className="snapshot-reorder-step-btn"
                          data-testid="snapshot-reorder-left-btn"
                          data-reorder-step="1"
                          aria-label={`Move ${label} left`}
                          disabled={idx === 0}
                          onClick={(e) => handleMoveStep(e, idx, -1)}
                        >
                          ‹
                        </button>
                        <button
                          type="button"
                          className="snapshot-reorder-step-btn"
                          data-testid="snapshot-reorder-right-btn"
                          data-reorder-step="1"
                          aria-label={`Move ${label} right`}
                          disabled={idx === localOrder.length - 1}
                          onClick={(e) => handleMoveStep(e, idx, 1)}
                        >
                          ›
                        </button>
                      </div>
                    )}
                  </>
                )}
              </div>
            );
          })}
        </div>
      )}

      {isOwner && localOrder.length > 0 && !manageMode && (
        <div className="snapshot-scrub-hint">Hold on icons to reorder or delete · Tap to view &amp; share</div>
      )}
    </section>
  );
}
