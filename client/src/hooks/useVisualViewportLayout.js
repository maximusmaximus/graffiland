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

  const [metrics, setMetrics] = useState(() => {
    if (typeof window === 'undefined') {
      return {
        top: 0,
        left: 0,
        width: 0,
        height: 0,
        keyboardInset: 0,
        keyboardOpen: false,
        compact: false,
        vkOverlaysContent: false,
        vkInsetHeight: 0,
        viewportShrunk: false,
        inputFocused: false
      };
    }
    const init = computeVisualViewportLayout(window);
    baselineRef.current = { width: init.width, height: Math.max(init.height, window.innerHeight || 0) };
    const vkSupported = Boolean(preferVirtualKeyboardOverlay && isVirtualKeyboardSupported());
    const initVkH = vkSupported ? readVirtualKeyboardInsetHeight() : 0;
    return {
      ...init,
      keyboardInset: Math.max(init.keyboardInset, initVkH),
      keyboardOpen: Boolean(init.keyboardOpen || initVkH >= 80),
      compact: Boolean(init.compact || initVkH >= 80),
      vkOverlaysContent: vkSupported,
      vkInsetHeight: initVkH,
      viewportShrunk: init.keyboardInset >= 110,
      inputFocused: false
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
      } else if (curH > baselineRef.current.height) {
        baselineRef.current.height = curH;
      }

      const base = computeVisualViewportLayout(window, {
        baselineHeight: baselineRef.current.height,
        inputFocused: inputFocusedRef.current
      });

      const vkActive = Boolean(vkOverlayActiveRef.current);
      const liveVkH = vkActive
        ? Math.max(0, vkInsetHeightRef.current, readVirtualKeyboardInsetHeight())
        : 0;
      const vkInsetHeight = vkActive ? liveVkH : 0;
      const viewportShrunk = base.keyboardInset >= 110;
      const keyboardInset = Math.max(base.keyboardInset, vkInsetHeight);
      const keyboardOpen = Boolean(base.keyboardOpen || vkInsetHeight >= 80);
      const compact = Boolean(base.compact || keyboardOpen);
      const inputFocused = Boolean(inputFocusedRef.current);

      const next = {
        ...base,
        keyboardInset,
        keyboardOpen,
        compact,
        vkOverlaysContent: vkActive,
        vkInsetHeight,
        viewportShrunk,
        inputFocused
      };

      setMetrics((prev) => {
        if (
          prev.top === next.top &&
          prev.left === next.left &&
          prev.width === next.width &&
          prev.height === next.height &&
          prev.keyboardInset === next.keyboardInset &&
          prev.keyboardOpen === next.keyboardOpen &&
          prev.compact === next.compact &&
          prev.vkOverlaysContent === next.vkOverlaysContent &&
          prev.vkInsetHeight === next.vkInsetHeight &&
          prev.viewportShrunk === next.viewportShrunk &&
          prev.inputFocused === next.inputFocused
        ) {
          return prev;
        }
        return next;
      });
    };

    let vkLease = null;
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
      vkInsetHeightRef.current = 0;
    }

    const onFocusIn = (e) => {
      if (isTextInputElement(e?.target)) {
        inputFocusedRef.current = true;
        measure();
        // Follow-up measurements after mobile virtual keyboard animation completes
        queueTimeout(measure, 160);
        queueTimeout(measure, 360);
      }
    };

    const onFocusOut = () => {
      queueTimeout(() => {
        inputFocusedRef.current = isTextInputElement(document.activeElement);
        if (!inputFocusedRef.current && vkOverlayActiveRef.current) {
          vkInsetHeightRef.current = readVirtualKeyboardInsetHeight();
        }
        measure();
      }, 60);
    };

    const onFullscreenTransition = () => {
      measure();
      queueTimeout(measure, 140);
      queueTimeout(measure, 360);
    };

    measure();

    const vv = window.visualViewport;
    vv?.addEventListener?.('resize', measure);
    vv?.addEventListener?.('scroll', measure);
    window.addEventListener('resize', measure);
    window.addEventListener('orientationchange', onFullscreenTransition);
    document.addEventListener('fullscreenchange', onFullscreenTransition);
    document.addEventListener('webkitfullscreenchange', onFullscreenTransition);
    document.addEventListener('focusin', onFocusIn);
    document.addEventListener('focusout', onFocusOut);

    return () => {
      for (const id of timers) clearTimeout(id);
      timers.clear();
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
    };
  }, [active, preferVirtualKeyboardOverlay]);

  return metrics;
}
