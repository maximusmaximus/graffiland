import React, { useEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../../utils/haptics.js';
import {
  computeCenterToolReticleMetrics,
  DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW,
  isInteractiveDrawTool
} from '../../utils/toolReticleSizing.js';

export const RETICLE_HOLD_LOCK_DRAW_MS = 180;
const POINTER_CLICK_DEDUPE_MS = 400;

/**
 * Interactive centered 65vw target zone & live tool-diameter reticle circle for all
 * active drawing tools (Brush, Pencil, future Pen, experimental calligraphy Spraycan,
 * Stack, and Eraser).
 *
 * - Target hit area spans 65% of the viewport width (`65vw`) centered away from left/right HUD rails.
 * - Inner visual circle scales dynamically to the selected tool and block size (up to 10× for Pencil),
 *   or visualizes the Spraycan dual-size start→end calligraphy taper.
 * - Pencil / Pen plane lock UX lives cleanly on this center icon (no floating Switch Plane popup):
 *   tap while unlocked to pick/lock the previewed face or surface plane, hold to draw continuously
 *   strictly along that last selected plane, and tap the locked icon anytime to unlock & relock.
 */
export default function ToolCenterReticle({
  tool = 'brush',
  blockSize = 1,
  spraycanStartPx = 1,
  spraycanEndPx = 6,
  spraycanProgress = 0,
  color = '#00f5d4',
  reachMeters = 1.8,
  surfaceAnchor = null,
  painting = false,
  vFovDeg = 65,
  onSetCenterSurface = null,
  onUnlockCenterSurface = null,
  onDrawAtCenter = null,
  onStartCenterToolHold = null,
  onStartCenterBrushHold = null,
  onStopCenterBrushHold = null
}) {
  const [viewportSize, setViewportSize] = useState(() =>
    typeof window !== 'undefined'
      ? { w: window.innerWidth || 390, h: window.innerHeight || 844 }
      : { w: 390, h: 844 }
  );

  const holdTimerRef = useRef(null);
  const activePointerIdRef = useRef(null);
  const holdTriggeredRef = useRef(false);
  const holdingContinuousRef = useRef(false);
  const wasLockedOnDownRef = useRef(false);
  const lastPointerHandledAtRef = useRef(0);

  const clearHoldTimer = () => {
    if (holdTimerRef.current) {
      clearTimeout(holdTimerRef.current);
      holdTimerRef.current = null;
    }
  };

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const syncSize = () =>
      setViewportSize({
        w: window.innerWidth || 390,
        h: window.innerHeight || 844
      });
    const handleWindowBlur = () => {
      clearHoldTimer();
      activePointerIdRef.current = null;
      holdTriggeredRef.current = false;
      if (holdingContinuousRef.current) {
        holdingContinuousRef.current = false;
        onStopCenterBrushHold?.();
      }
    };
    window.addEventListener('resize', syncSize, { passive: true });
    window.addEventListener('blur', handleWindowBlur);
    return () => {
      window.removeEventListener('resize', syncSize);
      window.removeEventListener('blur', handleWindowBlur);
    };
  }, [onStopCenterBrushHold]);

  // Clean up timers & active hold stroke on unmount or tool switch
  useEffect(() => {
    return () => {
      clearHoldTimer();
      activePointerIdRef.current = null;
      holdTriggeredRef.current = false;
      if (holdingContinuousRef.current) {
        holdingContinuousRef.current = false;
        onStopCenterBrushHold?.();
      }
    };
  }, [tool, onStopCenterBrushHold]);

  const normalizedTool = String(tool || '').trim().toLowerCase();
  if (!isInteractiveDrawTool(normalizedTool)) {
    return <div className="reticle" />;
  }

  const isPencil = normalizedTool === 'pencil' || normalizedTool === 'pen';
  const isSpraycan = normalizedTool === 'spraycan';
  const isBrush = normalizedTool === 'brush';
  const isDirectActionTool = normalizedTool === 'erase' || normalizedTool === 'stack';

  const isSurfaceLocked = Boolean(surfaceAnchor?.locked);
  const activeDepthM =
    isSurfaceLocked && Number(surfaceAnchor.depthM) > 0
      ? Number(surfaceAnchor.depthM)
      : Number(reachMeters) || 1.8;

  const metrics = computeCenterToolReticleMetrics({
    tool: normalizedTool,
    blockSize,
    spraycanStartPx,
    spraycanEndPx,
    spraycanProgress,
    depthMeters: activeDepthM,
    vFovDeg,
    viewportHeightPx: viewportSize.h,
    viewportWidthPx: viewportSize.w
  });

  const hitHeightPx = Math.max(
    96,
    Math.min(
      280,
      Math.max(metrics.diameterPx + 42, Math.round(metrics.hitWidthPx * 0.68))
    )
  );

  const handlePointerDown = (e) => {
    if (e.button && e.button !== 0) return;
    e.stopPropagation();
    // Ignore secondary multi-touch pointers while a primary hold/tap owns the draw zone
    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
      return;
    }
    activePointerIdRef.current = e.pointerId;
    holdTriggeredRef.current = false;
    holdingContinuousRef.current = false;
    wasLockedOnDownRef.current = isSurfaceLocked;
    try {
      e.currentTarget.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore synthetic pointers
    }
    clearHoldTimer();

    holdTimerRef.current = setTimeout(() => {
      holdTimerRef.current = null;
      if (activePointerIdRef.current === null) return;
      holdTriggeredRef.current = true;

      if (!isDirectActionTool && !wasLockedOnDownRef.current) {
        const lockedResult = onSetCenterSurface?.({ silent: true });
        if (lockedResult === null || lockedResult === false) {
          return;
        }
      }

      triggerHaptic('reticleLock');
      if (isBrush) {
        holdingContinuousRef.current = true;
        if (typeof onStartCenterToolHold === 'function') {
          onStartCenterToolHold('brush', activePointerIdRef.current);
        } else {
          onStartCenterBrushHold?.(activePointerIdRef.current);
        }
      } else if (isSpraycan) {
        holdingContinuousRef.current = true;
        if (typeof onStartCenterToolHold === 'function') {
          onStartCenterToolHold('spraycan', activePointerIdRef.current);
        } else {
          onStartCenterBrushHold?.(activePointerIdRef.current);
        }
      } else if (isPencil || isDirectActionTool) {
        if (typeof onStartCenterToolHold === 'function') {
          holdingContinuousRef.current = true;
          onStartCenterToolHold(normalizedTool, activePointerIdRef.current);
        } else {
          onDrawAtCenter?.();
        }
      } else {
        onDrawAtCenter?.();
      }
    }, RETICLE_HOLD_LOCK_DRAW_MS);
  };

  const handlePointerUp = (e) => {
    e.stopPropagation();
    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
      return;
    }
    clearHoldTimer();
    try {
      e.currentTarget.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }

    const hadActivePointer = activePointerIdRef.current !== null;
    activePointerIdRef.current = null;
    lastPointerHandledAtRef.current = performance.now();

    const wasHold = holdTriggeredRef.current;
    holdTriggeredRef.current = false;

    if (holdingContinuousRef.current) {
      holdingContinuousRef.current = false;
      onStopCenterBrushHold?.();
      return;
    }

    if (wasHold || !hadActivePointer) {
      return;
    }

    if (isDirectActionTool) {
      onDrawAtCenter?.();
      return;
    }

    // Quick click/tap: if already locked -> unlock so user can pick any direction/plane;
    // if unlocked -> lock at current center surface/face (and place block on Pencil/Pen).
    if (wasLockedOnDownRef.current) {
      navigator.vibrate?.(6);
      onUnlockCenterSurface?.();
    } else {
      const lockedResult = onSetCenterSurface?.();
      if (lockedResult !== null && lockedResult !== false && isPencil) {
        onDrawAtCenter?.();
      }
    }
  };

  const handlePointerCancel = (e) => {
    e.stopPropagation();
    if (activePointerIdRef.current !== null && activePointerIdRef.current !== e.pointerId) {
      return;
    }
    clearHoldTimer();
    activePointerIdRef.current = null;
    holdTriggeredRef.current = false;
    lastPointerHandledAtRef.current = performance.now();
    if (holdingContinuousRef.current) {
      holdingContinuousRef.current = false;
      onStopCenterBrushHold?.();
    }
  };

  const handleClick = (e) => {
    e.stopPropagation();
    if (performance.now() - lastPointerHandledAtRef.current < POINTER_CLICK_DEDUPE_MS) {
      return;
    }
    if (isDirectActionTool) {
      onDrawAtCenter?.();
      return;
    }
    if (isSurfaceLocked) {
      onUnlockCenterSurface?.();
    } else {
      const lockedResult = onSetCenterSurface?.();
      if (lockedResult !== null && lockedResult !== false && isPencil) {
        onDrawAtCenter?.();
      }
    }
  };

  const planeShortLabel = String(surfaceAnchor?.label || 'Plane')
    .replace(/\s*\/\s*Surface$/i, '')
    .trim();

  const ariaLabel = isSpraycan
    ? isSurfaceLocked
      ? `Experimental Spraycan (${metrics.sizePresetLabel}) locked — hold center target area to spray tapered 3D calligraphy or tap to unlock`
      : `Experimental Spraycan (${metrics.sizePresetLabel}) — hold center target area to lock and spray tapered 3D calligraphy`
    : normalizedTool === 'erase'
      ? 'Eraser target area (65% viewport width) — tap or hold to erase blocks'
      : normalizedTool === 'stack'
        ? 'Stack target area (65% viewport width) — tap or hold to attach blocks onto faces'
        : isSurfaceLocked
          ? isPencil
            ? `Plane locked (${planeShortLabel}, Pencil size ${metrics.sizePresetLabel}) — hold to draw continuously on this plane or tap lock icon to unlock and pick any face direction`
            : `Location locked (Brush, size ${metrics.sizePresetLabel}) — hold to draw here or click to change location`
          : isPencil
            ? `Plane unlocked (Pencil, size ${metrics.sizePresetLabel}) — aim at any block face or surface, then tap or hold to lock and draw`
            : `Hold circle to lock and draw here (Brush, size ${metrics.sizePresetLabel})`;

  const captionText = isSpraycan
    ? isSurfaceLocked
      ? `EXP · ${metrics.sizePresetLabel} · Hold spray · Tap 🔒`
      : `EXP · ${metrics.sizePresetLabel} · Hold to spray`
    : normalizedTool === 'erase'
      ? 'Erase · Tap or hold block'
      : normalizedTool === 'stack'
        ? `${metrics.sizePresetLabel} · Tap or hold to stack`
        : isSurfaceLocked
          ? isPencil
            ? `${metrics.sizePresetLabel} · ${planeShortLabel} · Hold draw · Tap 🔒`
            : `${metrics.sizePresetLabel} · Hold draw · Tap to move`
          : isPencil
            ? `${metrics.sizePresetLabel} · Tap face/surface to lock plane`
            : `${metrics.sizePresetLabel} · Hold to lock & draw`;

  const ringColor = normalizedTool === 'erase' ? '#ff3e7f' : color || '#00f5d4';

  return (
    <button
      type="button"
      className={`reticle is-tool-circle is-tool-${normalizedTool} ${
        !isDirectActionTool
          ? isSurfaceLocked
            ? 'is-surface-set is-surface-locked'
            : 'needs-surface'
          : 'is-direct-draw-tool'
      } ${painting ? 'is-painting' : ''}`}
      data-testid="tool-center-reticle"
      data-tool={normalizedTool}
      data-block-size={String(metrics.blockScale)}
      data-size-label={metrics.sizePresetLabel}
      data-diameter-px={String(metrics.diameterPx)}
      data-block-diameter-px={String(metrics.blockDiameterPx)}
      data-target-width-vw={String(DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW)}
      data-target-width-px={String(metrics.hitWidthPx)}
      data-surface-set={isSurfaceLocked ? 'true' : 'false'}
      data-surface-locked={isSurfaceLocked ? 'true' : 'false'}
      style={{
        width: `${DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW}vw`,
        height: `${hitHeightPx}px`,
        '--reticle-color': ringColor
      }}
      aria-label={ariaLabel}
      title={ariaLabel}
      onPointerDown={handlePointerDown}
      onPointerUp={handlePointerUp}
      onPointerCancel={handlePointerCancel}
      onClick={handleClick}
      onContextMenu={(e) => e.preventDefault()}
    >
      <span
        className="tool-reticle-ring"
        data-testid="tool-reticle-ring"
        style={{
          width: `${metrics.diameterPx}px`,
          height: `${metrics.diameterPx}px`
        }}
        aria-hidden="true"
      >
        {isSpraycan && metrics.endDiameterPx > metrics.diameterPx && (
          <span
            className="tool-reticle-spraycan-max-ring"
            data-testid="spraycan-max-ring"
            style={{
              width: `${metrics.endDiameterPx}px`,
              height: `${metrics.endDiameterPx}px`
            }}
          />
        )}
        {!isDirectActionTool && isSurfaceLocked && (
          <span
            className="tool-reticle-lock-dot"
            data-testid="tool-reticle-lock-dot"
            aria-hidden="true"
          >
            🔒
          </span>
        )}
        {isPencil && !isSurfaceLocked && (
          <span
            className="tool-reticle-unlock-dot"
            data-testid="tool-reticle-unlock-dot"
            aria-hidden="true"
          >
            🔓
          </span>
        )}
        {isBrush ? (
          <span
            className="tool-reticle-inner-block is-brush-core"
            style={{
              width: `${metrics.blockDiameterPx}px`,
              height: `${metrics.blockDiameterPx}px`
            }}
          />
        ) : isSpraycan ? (
          <span
            className="tool-reticle-inner-block is-spraycan-nib"
            style={{
              width: `${Math.max(16, metrics.blockDiameterPx)}px`,
              height: `${Math.max(6, Math.round(metrics.blockDiameterPx * 0.28))}px`
            }}
          />
        ) : (
          <span
            className="tool-reticle-inner-block is-pencil-cube"
            style={{
              width: `${Math.max(10, Math.round(metrics.blockDiameterPx * 0.68))}px`,
              height: `${Math.max(10, Math.round(metrics.blockDiameterPx * 0.68))}px`
            }}
          />
        )}
        <span className="tool-reticle-center-dot" />
      </span>
      {!painting && (
        <span
          className={`tool-reticle-caption ${isSurfaceLocked ? 'is-locked' : 'is-prompt'}`}
          data-testid="tool-reticle-caption"
          aria-hidden="true"
        >
          {captionText}
        </span>
      )}
    </button>
  );
}
