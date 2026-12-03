import { useEffect, useRef, useState } from 'react';
import { computeVisualViewportLayout } from '../utils/visualViewportMetrics.js';
import {
  acquireVirtualKeyboardOverlay,
  isVirtualKeyboardSupported,
  readVirtualKeyboardInsetHeight
} from '../utils/virtualKeyboardOverlay.js';

function isTextInputElement(el) {
  if (!el || typeof el.tagName !== 'string') return false;
  const tag = el.tagName.toUpperCase();
  if (tag === 'TEXTAREA') return true;
  if (tag === 'INPUT') {
    const type = String(el.type || 'text').toLowerCase();
    return !['button', 'submit', 'reset', 'checkbox', 'radio', 'file', 'range', 'color'].includes(
      type
    );
  }
  return Boolean(el.isContentEditable);
}

/**
 * Tracks the live visual viewport (height, top offset, virtual keyboard open state)
 * so full-screen mobile overlays (Publish Art, Land Chat) sit flush against iOS Safari
 * & Android Chrome/Samsung virtual keyboards with zero bottom gap — including inside
 * Android Chrome WebXR `immersive-ar` (`dom-overlay`) via `navigator.virtualKeyboard.overlaysContent`.
 */
export function useVisualViewportLayout(
  active = true,
  { preferVirtualKeyboardOverlay = false } = {}
) {
  const baselineRef = useRef({ width: 0, height: 0 });
  const inputFocusedRef = useRef(false);
  const vkOverlayActiveRef = useRef(false);
  const vkInsetHeightRef = useRef(0);
  const hasObservedNativeResizeRef = useRef(false);
  const lastLiveKeyboardRef = useRef(false);

  const [metrics, setMetrics] = useState(() => {
    if (typeof window === 'undefined') {
      return {
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        baselineHeight: 0,
        keyboardInset: 0,
        keyboardOpen: false,
        compact: false,
        vkOverlaysContent: false,
        vkInsetHeight: 0,
        viewportShrunk: false,
        inputFocused: false,
        hasObservedNativeResize: false
      };
    }
    const init = computeVisualViewportLayout(window, {
      doc: typeof document !== 'undefined' ? document : null
    });
    const initBaselineH = Math.max(
      init.height,
      Math.round(window.innerHeight || 0),
      Math.round(window.visualViewport?.height || 0)
    );
    baselineRef.current = { width: init.width, height: initBaselineH };
    const vkSupported = Boolean(preferVirtualKeyboardOverlay && isVirtualKeyboardSupported());
    const initViewportShrunk = init.keyboardInset >= 110;
    const rawInitVkH = readVirtualKeyboardInsetHeight();
    const initVkH = initViewportShrunk ? 0 : rawInitVkH;
    const initObserved = Boolean(initViewportShrunk || initVkH >= 80);
    hasObservedNativeResizeRef.current = initObserved;
    return {
      ...init,
      baselineHeight: initBaselineH,
      keyboardInset: Math.max(init.keyboardInset, initVkH),
      keyboardOpen: Boolean(init.keyboardOpen || initVkH >= 80),
      compact: Boolean(init.compact || initVkH >= 80),
      vkOverlaysContent: vkSupported,
      vkInsetHeight: initVkH,
      viewportShrunk: initViewportShrunk,
      inputFocused: false,
      hasObservedNativeResize: initObserved
    };
  });

  useEffect(() => {
    if (!active || typeof window === 'undefined') return undefined;

    const timers = new Set();
    const queueTimeout = (fn, ms) => {
      const id = setTimeout(() => {
        timers.delete(id);
        fn();
      }, ms);
      timers.add(id);
    };

    const measure = () => {
      const curW = Math.round(window.visualViewport?.width || window.innerWidth || 0);
      const curH = Math.max(
        Math.round(window.visualViewport?.height || 0),
        Math.round(window.innerHeight || 0)
      );

      // Reset baseline when device rotates (width changes significantly)
      if (Math.abs(curW - baselineRef.current.width) > 40) {
        baselineRef.current = { width: curW, height: curH };
        hasObservedNativeResizeRef.current = false;
      } else if (curH > baselineRef.current.height) {
        baselineRef.current.height = curH;
      }

      const base = computeVisualViewportLayout(window, {
        baselineHeight: baselineRef.current.height,
        inputFocused: inputFocusedRef.current,
        doc: typeof document !== 'undefined' ? document : null
      });

      const vkActive = Boolean(vkOverlayActiveRef.current);
      const viewportShrunk = base.keyboardInset >= 110;
      const liveVkH = Math.max(0, vkInsetHeightRef.current, readVirtualKeyboardInsetHeight());
      // Never double-pad if the viewport itself already shrank; otherwise honor
      // VirtualKeyboard boundingRect even outside explicit WebXR overlay mode.
      const vkInsetHeight = viewportShrunk ? 0 : liveVkH;
      if (viewportShrunk || vkInsetHeight >= 80) {
        hasObservedNativeResizeRef.current = true;
      }
      const keyboardInset = Math.max(base.keyboardInset, vkInsetHeight);
      const keyboardOpen = Boolean(base.keyboardOpen || vkInsetHeight >= 80);
      const compact = Boolean(base.compact || keyboardOpen);
      const inputFocused = Boolean(inputFocusedRef.current);
      const hasObservedNativeResize = Boolean(hasObservedNativeResizeRef.current);
      lastLiveKeyboardRef.current = Boolean(viewportShrunk || vkInsetHeight >= 80);

      const next = {
        ...base,
        baselineHeight: baselineRef.current.height,
        keyboardInset,
        keyboardOpen,
        compact,
        vkOverlaysContent: vkActive,
        vkInsetHeight,
        viewportShrunk,
        inputFocused,
        hasObservedNativeResize
      };

      setMetrics((prev) => {
        if (
          prev.top === next.top &&
          prev.left === next.left &&
          prev.width === next.width &&
          prev.height === next.height &&
          prev.baselineHeight === next.baselineHeight &&
          prev.keyboardInset === next.keyboardInset &&
          prev.keyboardOpen === next.keyboardOpen &&
          prev.compact === next.compact &&
          prev.vkOverlaysContent === next.vkOverlaysContent &&
          prev.vkInsetHeight === next.vkInsetHeight &&
          prev.viewportShrunk === next.viewportShrunk &&
          prev.inputFocused === next.inputFocused &&
          prev.hasObservedNativeResize === next.hasObservedNativeResize
        ) {
          return prev;
        }
        return next;
      });
    };

    let vkLease = null;
    let passiveVk = null;
    let passiveVkHandler = null;
    if (preferVirtualKeyboardOverlay) {
      vkLease = acquireVirtualKeyboardOverlay({
        onGeometryChange: (heightPx) => {
          vkInsetHeightRef.current = heightPx;
          measure();
        }
      });
      vkOverlayActiveRef.current = Boolean(vkLease.active);
      vkInsetHeightRef.current = vkLease.insetHeight;
    } else {
      vkOverlayActiveRef.current = false;
      vkInsetHeightRef.current = readVirtualKeyboardInsetHeight();
      // Passively listen to VirtualKeyboard geometrychange even when overlaysContent wasn't
      // explicitly requested (handles Chrome Android builds where overlaysContent stayed on
      // or boundingRect reports IME height without resizing visualViewport).
      if (
        typeof navigator !== 'undefined' &&
        navigator.virtualKeyboard &&
        typeof navigator.virtualKeyboard.addEventListener === 'function'
      ) {
        passiveVk = navigator.virtualKeyboard;
        passiveVkHandler = () => {
          vkInsetHeightRef.current = readVirtualKeyboardInsetHeight();
          measure();
        };
        try {
          passiveVk.addEventListener('geometrychange', passiveVkHandler);
        } catch {
          passiveVk = null;
          passiveVkHandler = null;
        }
      }
    }

    let lastFocusProbeAt = 0;
    const onFocusIn = (e) => {
      if (isTextInputElement(e?.target)) {
        inputFocusedRef.current = true;
        measure();
        const now = Date.now();
        if (now - lastFocusProbeAt > 40) {
          lastFocusProbeAt = now;
          // Follow-up measurements cover fast iOS/Gboard and slower Samsung One UI IME animations
          for (const delayMs of [80, 180, 340, 560, 820]) {
            queueTimeout(measure, delayMs);
          }
        }
      }
    };

    const onInput = (e) => {
      if (isTextInputElement(e?.target)) {
        inputFocusedRef.current = true;
        if (!lastLiveKeyboardRef.current) {
          measure();
        }
      }
    };

    let lastBlurProbeAt = 0;
    const onFocusOut = () => {
      const now = Date.now();
      if (now - lastBlurProbeAt <= 40) return;
      lastBlurProbeAt = now;
      const checkBlur = () => {
        inputFocusedRef.current = isTextInputElement(document.activeElement);
        if (!inputFocusedRef.current) {
          vkInsetHeightRef.current = readVirtualKeyboardInsetHeight();
        }
        measure();
      };
      queueTimeout(checkBlur, 60);
      queueTimeout(checkBlur, 260);
    };

    const onFullscreenTransition = () => {
      measure();
      queueTimeout(measure, 140);
      queueTimeout(measure, 360);
    };

    measure();

    let docResizeObserver = null;
    if (typeof ResizeObserver === 'function' && document.documentElement) {
      try {
        docResizeObserver = new ResizeObserver(() => {
          measure();
        });
        docResizeObserver.observe(document.documentElement);
      } catch {
        docResizeObserver = null;
      }
    }

    const vv = window.visualViewport;
    vv?.addEventListener?.('resize', measure);
    vv?.addEventListener?.('scroll', measure);
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', onFullscreenTransition);
    document.addEventListener('fullscreenchange', onFullscreenTransition);
    document.addEventListener('webkitfullscreenchange', onFullscreenTransition);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);
    document.addEventListener('focus', onFocusIn, true);
    document.addEventListener('blur', onFocusOut, true);
    document.addEventListener('input', onInput, { passive: true });

    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
      docResizeObserver?.disconnect?.();
      if (passiveVk && passiveVkHandler) {
        try {
          passiveVk.removeEventListener('geometrychange', passiveVkHandler);
        } catch {
          // ignore listener cleanup errors
        }
      }
      vkLease?.release?.();
      vkOverlayActiveRef.current = false;
      vkInsetHeightRef.current = 0;
      vv?.removeEventListener?.('resize', measure);
      vv?.removeEventListener?.('scroll', measure);
      window.removeEventListener('resize', measure);
      window.removeEventListener('orientationchange', onFullscreenTransition);
      document.removeEventListener('fullscreenchange', onFullscreenTransition);
      document.removeEventListener('webkitfullscreenchange', onFullscreenTransition);
      document.removeEventListener('focusin', onFocusIn);
      document.removeEventListener('focusout', onFocusOut);
      document.removeEventListener('focus', onFocusIn, true);
      document.removeEventListener('blur', onFocusOut, true);
      document.removeEventListener('input', onInput);
    };
  }, [active, preferVirtualKeyboardOverlay]);

  return metrics;
}
