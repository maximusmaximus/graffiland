import React, { useCallback, useEffect, useRef, useState } from 'react';

/**
 * Pure overflow calculation for vertical transparent-to-black edge fade cues.
 * Signals `top: true` when scrolled down past `thresholdPx` and `bottom: true`
 * when at least `thresholdPx` of scrollable content remains below the fold.
 *
 * @param {{
 *   scrollTop?: number,
 *   scrollHeight?: number,
 *   clientHeight?: number,
 *   thresholdPx?: number
 * }} metrics
 * @returns {{ top: boolean, bottom: boolean }}
 */
export function computeScrollEdgeFade({
  scrollTop = 0,
  scrollHeight = 0,
  clientHeight = 0,
  thresholdPx = 4
} = {}) {
  const st = Math.max(0, Number(scrollTop) || 0);
  const sh = Math.max(0, Number(scrollHeight) || 0);
  const ch = Math.max(0, Number(clientHeight) || 0);
  const eps = Math.max(1, Number(thresholdPx) || 4);
  if (ch <= 0 || sh <= ch + eps) {
    return { top: false, bottom: false };
  }
  return {
    top: st > eps,
    bottom: st + ch < sh - eps
  };
}

/**
 * Tracks whether a vertically scrollable container has hidden overflow above
 * and/or below its visible fold, refreshing on scroll, resize, and DOM mutations.
 *
 * @param {any[]} [deps]
 * @param {{ thresholdPx?: number, enabled?: boolean }} [options]
 */
export function useScrollEdgeFade(deps = [], { thresholdPx = 4, enabled = true } = {}) {
  const ref = useRef(null);
  const [edges, setEdges] = useState({ top: false, bottom: false });

  const refresh = useCallback(
    (nodeOverride = null) => {
      if (!enabled) {
        setEdges((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
        return;
      }
      const el = nodeOverride || ref.current;
      if (!el) return;
      const next = computeScrollEdgeFade({
        scrollTop: el.scrollTop,
        scrollHeight: el.scrollHeight,
        clientHeight: el.clientHeight,
        thresholdPx
      });
      setEdges((prev) =>
        prev.top === next.top && prev.bottom === next.bottom ? prev : next
      );
    },
    [enabled, thresholdPx]
  );

  const onScroll = useCallback(
    (e) => {
      refresh(e?.currentTarget || null);
    },
    [refresh]
  );

  useEffect(() => {
    if (!enabled) {
      setEdges((prev) => (prev.top || prev.bottom ? { top: false, bottom: false } : prev));
      return undefined;
    }
    const el = ref.current;
    if (!el) return undefined;

    let disposed = false;
    let rafId = null;
    const scheduleRefresh = () => {
      if (disposed || rafId !== null) return;
      if (typeof requestAnimationFrame === 'function') {
        rafId = requestAnimationFrame(() => {
          rafId = null;
          if (!disposed) refresh(el);
        });
      } else {
        refresh(el);
      }
    };

    refresh(el);
    scheduleRefresh();

    let ro = null;
    if (typeof ResizeObserver === 'function') {
      ro = new ResizeObserver(scheduleRefresh);
      ro.observe(el);
    }

    const handleWinResize = scheduleRefresh;
    if (typeof window !== 'undefined') {
      window.addEventListener('resize', handleWinResize, { passive: true });
    }

    return () => {
      disposed = true;
      if (rafId !== null && typeof cancelAnimationFrame === 'function') {
        cancelAnimationFrame(rafId);
        rafId = null;
      }
      ro?.disconnect?.();
      if (typeof window !== 'undefined') {
        window.removeEventListener('resize', handleWinResize);
      }
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled, refresh, ...deps]);

  return { ref, edges, onScroll, refresh };
}

/**
 * Sticky, pointer-events-none transparent-to-black vertical depth gradient
 * placed at the top or bottom inside a scrollable panel/sheet.
 */
export function ScrollEdgeFade({ position = 'bottom', visible = false, className = '' }) {
  const pos = position === 'top' ? 'top' : 'bottom';
  return (
    <div
      className={`scroll-edge-fade is-${pos}${visible ? ' is-visible' : ''}${
        className ? ` ${className}` : ''
      }`}
      data-testid={`scroll-edge-fade-${pos}`}
      data-visible={visible ? 'true' : 'false'}
      aria-hidden="true"
    />
  );
}

export default ScrollEdgeFade;
