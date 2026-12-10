import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { triggerHaptic } from '../../utils/haptics.js';
import {
  collectReticleCaptionObstacles,
  computeCenterToolReticleMetrics,
  computeReticleBadgeCorner,
  computeReticleCaptionPlacement,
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

  const [captionPlacement, setCaptionPlacement] = useState(null);
  const [badgeCorner, setBadgeCorner] = useState('top-left');

  const reticleRef = useRef(null);
  const ringRef = useRef(null);
  const sprayMaxRingRef = useRef(null);
  const captionRef = useRef(null);
  const naturalCaptionSizeRef = useRef({ text: '', width: 0, height: 0 });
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
  const isDrawTool = isInteractiveDrawTool(normalizedTool);
  const isPencil = normalizedTool === 'pencil' || normalizedTool === 'pen';
  const isSpraycan = normalizedTool === 'spraycan';
  const isBrush = normalizedTool === 'brush';
  const isDirectActionTool = normalizedTool === 'erase' || normalizedTool === 'stack';

  const isSurfaceLocked = Boolean(surfaceAnchor?.locked);
  const activeDepthM =
    isSurfaceLocked && Number(surfaceAnchor.depthM) > 0
      ? Number(surfaceAnchor.depthM)
      : Number(reachMeters) || 1.8;

  const metrics = isDrawTool
    ? computeCenterToolReticleMetrics({
        tool: normalizedTool,
        blockSize,
        spraycanStartPx,
        spraycanEndPx,
        spraycanProgress,
        depthMeters: activeDepthM,
        vFovDeg,
        viewportHeightPx: viewportSize.h,
        viewportWidthPx: viewportSize.w
      })
    : null;

  const innerRingDiameterPx = metrics ? metrics.diameterPx : 0;
  const visualRingDiameterPx = metrics
    ? Math.max(metrics.diameterPx, isSpraycan ? metrics.endDiameterPx || 0 : 0)
    : 0;
  const blockCoreDiameterPx = metrics ? metrics.blockDiameterPx || 24 : 24;

  const planeShortLabel = String(surfaceAnchor?.label || 'Plane')
    .replace(/\s*\/\s*Surface$/i, '')
    .trim();

  const toolDisplayName =
    normalizedTool === 'pen'
      ? 'Pen'
      : isPencil
        ? 'Pencil'
        : isSpraycan
          ? 'Spraycan'
          : normalizedTool === 'erase'
            ? 'Eraser'
            : normalizedTool === 'stack'
              ? 'Stack'
              : 'Brush';

  const captionText = !metrics
    ? ''
    : isSpraycan
      ? isSurfaceLocked
        ? `${toolDisplayName} · EXP · ${metrics.sizePresetLabel} · Hold spray · Tap 🔒`
        : `${toolDisplayName} · EXP · ${metrics.sizePresetLabel} · Hold to spray`
      : normalizedTool === 'erase'
        ? `${toolDisplayName} · Tap or hold block`
        : normalizedTool === 'stack'
          ? `${toolDisplayName} · ${metrics.sizePresetLabel} · Tap or hold`
          : isSurfaceLocked
            ? isPencil
              ? `${toolDisplayName} · ${metrics.sizePresetLabel} · ${planeShortLabel} · Hold draw · Tap 🔒`
              : `${toolDisplayName} · ${metrics.sizePresetLabel} · Hold draw · Tap to move`
            : isPencil
              ? `${toolDisplayName} · ${metrics.sizePresetLabel} · Tap face/surface to lock`
              : `${toolDisplayName} · ${metrics.sizePresetLabel} · Hold to lock & draw`;

  const useIsoLayoutEffect = typeof window !== 'undefined' ? useLayoutEffect : useEffect;

  useIsoLayoutEffect(() => {
    if (!isDrawTool || painting || typeof window === 'undefined') {
      return undefined;
    }
    const reticleEl = reticleRef.current;
    const captionEl = captionRef.current;
    if (!reticleEl || !captionEl) return undefined;

    const containerEl =
      reticleEl.closest?.('.mobile-fullscreen') || reticleEl.parentElement || document.body;
    const hostEl = reticleEl.offsetParent || containerEl;
    if (!hostEl || typeof hostEl.getBoundingClientRect !== 'function') return undefined;

    const measureNaturalCaption = () => {
      const cached = naturalCaptionSizeRef.current;
      if (cached.text === captionText && cached.width > 0 && cached.height > 0) {
        return { width: cached.width, height: cached.height };
      }
      const prevWhiteSpace = captionEl.style.whiteSpace;
      const prevMaxWidth = captionEl.style.maxWidth;
      const prevWidth = captionEl.style.width;
      const wasCompact = captionEl.classList.contains('is-compact');
      if (wasCompact) {
        captionEl.style.whiteSpace = 'nowrap';
        captionEl.style.maxWidth = 'none';
        captionEl.style.width = 'max-content';
      }
      const rect = captionEl.getBoundingClientRect();
      if (wasCompact) {
        captionEl.style.whiteSpace = prevWhiteSpace;
        captionEl.style.maxWidth = prevMaxWidth;
        captionEl.style.width = prevWidth;
      }
      const width = Math.ceil(rect?.width || captionEl.offsetWidth || 0);
      const height = Math.ceil(rect?.height || captionEl.offsetHeight || 0);
      if (width > 0 && height > 0) {
        naturalCaptionSizeRef.current = { text: captionText, width, height };
      }
      return { width, height };
    };

    const recompute = () => {
      const rEl = reticleRef.current;
      const cEl = captionRef.current;
      if (!rEl || !cEl) return;
      const hostRect = hostEl.getBoundingClientRect();
      if (!hostRect || hostRect.width < 120 || hostRect.height < 120) {
        return;
      }

      const ringEl = ringRef.current || rEl;
      const rawRing = ringEl.getBoundingClientRect();
      if (!rawRing || (rawRing.width < 2 && rawRing.height < 2)) {
        return;
      }

      let aLeft = rawRing.left;
      let aTop = rawRing.top;
      let aRight = rawRing.right;
      let aBottom = rawRing.bottom;
      const maxRingEl = sprayMaxRingRef.current;
      if (maxRingEl && typeof maxRingEl.getBoundingClientRect === 'function') {
        const mr = maxRingEl.getBoundingClientRect();
        if (mr && mr.width > 0 && mr.height > 0) {
          aLeft = Math.min(aLeft, mr.left);
          aTop = Math.min(aTop, mr.top);
          aRight = Math.max(aRight, mr.right);
          aBottom = Math.max(aBottom, mr.bottom);
        }
      }

      // Reserve the full target ring diameter immediately so placement never lags mid-transition
      const cx = (aLeft + aRight) * 0.5;
      const cy = (aTop + aBottom) * 0.5;
      const halfTarget = visualRingDiameterPx * 0.5;
      if (halfTarget > 0) {
        aLeft = Math.min(aLeft, cx - halfTarget);
        aRight = Math.max(aRight, cx + halfTarget);
        aTop = Math.min(aTop, cy - halfTarget);
        aBottom = Math.max(aBottom, cy + halfTarget);
      }

      const captionSize = measureNaturalCaption();
      if (!(captionSize.width > 0) || !(captionSize.height > 0)) {
        return;
      }

      let vpLeft = 0;
      let vpTop = 0;
      let vpRight = hostRect.width;
      let vpBottom = hostRect.height;
      const vv = window.visualViewport;
      if (vv && vv.width >= 180 && vv.height >= 180) {
        const ivLeft = Math.max(hostRect.left, vv.offsetLeft);
        const ivTop = Math.max(hostRect.top, vv.offsetTop);
        const ivRight = Math.min(hostRect.right, vv.offsetLeft + vv.width);
        const ivBottom = Math.min(hostRect.bottom, vv.offsetTop + vv.height);
        if (ivRight - ivLeft >= 180 && ivBottom - ivTop >= 180) {
          vpLeft = ivLeft - hostRect.left;
          vpTop = ivTop - hostRect.top;
          vpRight = ivRight - hostRect.left;
          vpBottom = ivBottom - hostRect.top;
        }
      }

      const obstacles = collectReticleCaptionObstacles({
        containerEl,
        hostRect,
        excludeEls: [rEl, cEl]
      });

      const relRingRect = {
        left: aLeft - hostRect.left,
        top: aTop - hostRect.top,
        right: aRight - hostRect.left,
        bottom: aBottom - hostRect.top
      };
      const relViewportRect = { left: vpLeft, top: vpTop, right: vpRight, bottom: vpBottom };

      const next = computeReticleCaptionPlacement({
        anchorRect: relRingRect,
        captionSize,
        viewportRect: relViewportRect,
        obstacles,
        coreHeightPx: blockCoreDiameterPx,
        gap: 8,
        obstaclePad: 6,
        edgePad: 10
      });

      const innerRingHalf = Math.max(innerRingDiameterPx * 0.5, (rawRing.right - rawRing.left) * 0.5);
      const innerRingRect = {
        left: cx - innerRingHalf - hostRect.left,
        top: cy - innerRingHalf - hostRect.top,
        right: cx + innerRingHalf - hostRect.left,
        bottom: cy + innerRingHalf - hostRect.top
      };
      const captionEstW = next.compact ? next.maxWidth : Math.min(captionSize.width, next.maxWidth);
      const captionEstH = next.compact ? Math.ceil(captionSize.height * 1.92) : captionSize.height;
      const captionBox = {
        left: next.left,
        top: next.top,
        right: next.left + captionEstW,
        bottom: next.top + captionEstH
      };
      const nextCorner = computeReticleBadgeCorner({
        ringRect: innerRingRect,
        viewportRect: relViewportRect,
        obstacles: [...obstacles, captionBox],
        badgeSizePx: 20,
        pad: 4,
        edgePad: 6
      });

      setBadgeCorner((prev) => (prev === nextCorner ? prev : nextCorner));
      setCaptionPlacement((prev) => {
        if (
          prev &&
          prev.placement === next.placement &&
          prev.left === next.left &&
          prev.top === next.top &&
          prev.maxWidth === next.maxWidth &&
          prev.compact === next.compact &&
          prev.blocked === next.blocked
        ) {
          return prev;
        }
        return next;
      });
    };

    let rafId = 0;
    const hasRaf = typeof window.requestAnimationFrame === 'function';
    const scheduleRecompute = () => {
      if (rafId) return;
      rafId = hasRaf
        ? window.requestAnimationFrame(() => {
            rafId = 0;
            recompute();
          })
        : window.setTimeout(() => {
            rafId = 0;
            recompute();
          }, 0);
    };

    recompute();

    const observedRingEl = ringRef.current;
    let resizeObs = null;
    if (typeof window.ResizeObserver === 'function') {
      resizeObs = new window.ResizeObserver(scheduleRecompute);
      resizeObs.observe(hostEl);
      if (observedRingEl) resizeObs.observe(observedRingEl);
      if (containerEl && containerEl !== hostEl) resizeObs.observe(containerEl);
    }

    const hudLayerEl = containerEl.querySelector?.('.hud-layer') || null;
    let mutationObs = null;
    if (typeof window.MutationObserver === 'function' && hudLayerEl) {
      mutationObs = new window.MutationObserver(scheduleRecompute);
      mutationObs.observe(hudLayerEl, {
        childList: true,
        subtree: true,
        attributes: true,
        attributeFilter: ['class', 'style', 'hidden', 'aria-hidden', 'data-placement']
      });
    }

    const handleTransitionEnd = () => scheduleRecompute();
    hudLayerEl?.addEventListener('transitionend', handleTransitionEnd, true);
    observedRingEl?.addEventListener('transitionend', handleTransitionEnd);

    const vv = window.visualViewport;
    window.addEventListener('resize', scheduleRecompute, { passive: true });
    vv?.addEventListener?.('resize', scheduleRecompute, { passive: true });
    vv?.addEventListener?.('scroll', scheduleRecompute, { passive: true });

    let cancelled = false;
    document.fonts?.ready
      ?.then(() => {
        if (cancelled) return;
        naturalCaptionSizeRef.current = { text: '', width: 0, height: 0 };
        scheduleRecompute();
      })
      .catch(() => {});

    return () => {
      cancelled = true;
      if (rafId) {
        if (hasRaf && typeof window.cancelAnimationFrame === 'function') {
          window.cancelAnimationFrame(rafId);
        } else {
          window.clearTimeout(rafId);
        }
      }
      resizeObs?.disconnect();
      mutationObs?.disconnect();
      hudLayerEl?.removeEventListener('transitionend', handleTransitionEnd, true);
      observedRingEl?.removeEventListener('transitionend', handleTransitionEnd);
      window.removeEventListener('resize', scheduleRecompute);
      vv?.removeEventListener?.('resize', scheduleRecompute);
      vv?.removeEventListener?.('scroll', scheduleRecompute);
    };
  }, [
    isDrawTool,
    painting,
    captionText,
    innerRingDiameterPx,
    visualRingDiameterPx,
    blockCoreDiameterPx,
    viewportSize.w,
    viewportSize.h
  ]);

  if (!isDrawTool || !metrics) {
    return <div className="reticle" />;
  }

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

  const ringColor = normalizedTool === 'erase' ? '#ff3e7f' : color || '#00f5d4';
  const fallbackOffsetY = Math.round(visualRingDiameterPx * 0.5 + 8);
  const captionStyle = captionPlacement
    ? {
        left: `${captionPlacement.left}px`,
        top: `${captionPlacement.top}px`,
        maxWidth: `${captionPlacement.maxWidth}px`,
        '--reticle-color': ringColor
      }
    : {
        '--reticle-caption-offset-y': `${fallbackOffsetY}px`,
        '--reticle-color': ringColor
      };

  return (
    <>
      <button
        ref={reticleRef}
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
          ref={ringRef}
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
              ref={sprayMaxRingRef}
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
              className={`tool-reticle-lock-dot is-corner-${badgeCorner}`}
              data-testid="tool-reticle-lock-dot"
              data-corner={badgeCorner}
              aria-hidden="true"
            >
              🔒
            </span>
          )}
          {isPencil && !isSurfaceLocked && (
            <span
              className={`tool-reticle-unlock-dot is-corner-${badgeCorner}`}
              data-testid="tool-reticle-unlock-dot"
              data-corner={badgeCorner}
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
      </button>
      {!painting && (
        <span
          ref={captionRef}
          className={`tool-reticle-caption ${isSurfaceLocked ? 'is-locked' : 'is-prompt'}${
            captionPlacement
              ? ` is-positioned is-pos-${captionPlacement.placement}${
                  captionPlacement.compact ? ' is-compact' : ''
                }`
              : ''
          }`}
          data-testid="tool-reticle-caption"
          data-placement={captionPlacement?.placement || 'below'}
          data-blocked={captionPlacement?.blocked ? 'true' : 'false'}
          style={captionStyle}
          aria-hidden="true"
        >
          {captionText}
        </span>
      )}
    </>
  );
}
