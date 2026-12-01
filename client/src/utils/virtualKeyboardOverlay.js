/**
 * Ref-counted VirtualKeyboard API (`navigator.virtualKeyboard.overlaysContent`) helper
 * and internal-container field scroller.
 *
 * On Android Chrome — especially inside WebXR `immersive-ar` (`dom-overlay` on `#root`)
 * with `interactive-widget=resizes-content` — letting the browser automatically shrink
 * WebContents for the IME triggers a Chromium status-bar inset bug where `#root:xr-overlay`
 * ends ~40px above the soft keyboard, exposing the raw ARCore camera feed in the gap.
 *
 * Enabling `navigator.virtualKeyboard.overlaysContent = true` while full-screen mobile
 * modals (Publish Art, Land Chat) are open keeps `#root:xr-overlay` 100% edge-to-edge
 * behind the keyboard with zero gap, while `geometrychange` + `env(keyboard-inset-height)`
 * let internal scroll containers pad cleanly above the keyboard.
 */

const leaseStateByVk = new WeakMap();

export function isVirtualKeyboardSupported(
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  if (!nav || !nav.virtualKeyboard) return false;
  try {
    return 'overlaysContent' in nav.virtualKeyboard;
  } catch {
    return false;
  }
}

export function readVirtualKeyboardInsetHeight(
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  if (!nav?.virtualKeyboard) return 0;
  try {
    const raw = Number(nav.virtualKeyboard.boundingRect?.height || 0);
    return Number.isFinite(raw) && raw > 0 ? Math.round(raw) : 0;
  } catch {
    return 0;
  }
}

/**
 * Acquires a ref-counted lease enabling `navigator.virtualKeyboard.overlaysContent = true`
 * and subscribes to `geometrychange` events. Returns `{ active, insetHeight, release }`.
 */
export function acquireVirtualKeyboardOverlay({
  nav = typeof navigator !== 'undefined' ? navigator : null,
  doc = typeof document !== 'undefined' ? document : null,
  onGeometryChange = null
} = {}) {
  if (!isVirtualKeyboardSupported(nav)) {
    return {
      active: false,
      insetHeight: 0,
      release: () => {}
    };
  }

  const vk = nav.virtualKeyboard;
  let state = leaseStateByVk.get(vk);
  if (!state) {
    let prevOverlaysContent = false;
    try {
      prevOverlaysContent = Boolean(vk.overlaysContent);
    } catch {
      prevOverlaysContent = false;
    }
    state = {
      count: 0,
      prevOverlaysContent,
      applied: false
    };
    leaseStateByVk.set(vk, state);
  }

  if (state.count === 0) {
    try {
      vk.overlaysContent = true;
      state.applied = Boolean(vk.overlaysContent);
    } catch {
      state.applied = false;
    }
  }
  state.count += 1;

  const syncDomInset = (heightPx) => {
    if (!doc?.documentElement) return;
    if (state.applied) {
      doc.documentElement.classList?.add('vk-overlays-content');
      doc.documentElement.style?.setProperty('--vk-inset-height', `${Math.max(0, heightPx)}px`);
    }
  };

  const initialHeight = state.applied ? readVirtualKeyboardInsetHeight(nav) : 0;
  syncDomInset(initialHeight);

  const handleGeometryChange = () => {
    const h = state.applied ? readVirtualKeyboardInsetHeight(nav) : 0;
    syncDomInset(h);
    onGeometryChange?.(h);
  };

  if (state.applied && typeof vk.addEventListener === 'function') {
    vk.addEventListener('geometrychange', handleGeometryChange);
  }

  let released = false;
  const release = () => {
    if (released) return;
    released = true;
    if (typeof vk.removeEventListener === 'function') {
      try {
        vk.removeEventListener('geometrychange', handleGeometryChange);
      } catch {
        // ignore listener cleanup errors
      }
    }
    state.count = Math.max(0, state.count - 1);
    if (state.count === 0) {
      if (state.applied) {
        try {
          vk.overlaysContent = state.prevOverlaysContent;
        } catch {
          // ignore restore errors
        }
      }
      if (doc?.documentElement) {
        doc.documentElement.classList?.remove('vk-overlays-content');
        doc.documentElement.style?.removeProperty('--vk-inset-height');
      }
      leaseStateByVk.delete(vk);
    }
  };

  return {
    active: state.applied,
    insetHeight: initialHeight,
    release
  };
}

/**
 * Scrolls a focused input/textarea into view strictly inside its own scrollable modal card
 * without invoking Element.scrollIntoView() (which also scrolls `window` / `#root:xr-overlay`
 * upward on mobile Chrome and shifts fixed overlays off the keyboard edge).
 */
export function scrollFieldInsideContainer(
  container,
  fieldEl,
  {
    bottomObstructionPx = 0,
    topMarginPx = 18,
    bottomMarginPx = 28,
    win = typeof window !== 'undefined' ? window : null,
    doc = typeof document !== 'undefined' ? document : null
  } = {}
) {
  if (win) {
    try {
      const sx = Number(win.scrollX ?? win.pageXOffset ?? 0);
      const sy = Number(win.scrollY ?? win.pageYOffset ?? 0);
      if (sx !== 0 || sy !== 0) {
        win.scrollTo?.(0, 0);
      }
    } catch {
      // ignore non-scrollable environments
    }
  }
  if (doc?.documentElement && doc.documentElement.scrollTop) {
    doc.documentElement.scrollTop = 0;
  }
  if (doc?.body && doc.body.scrollTop) {
    doc.body.scrollTop = 0;
  }

  if (
    !container ||
    !fieldEl ||
    typeof container.getBoundingClientRect !== 'function' ||
    typeof fieldEl.getBoundingClientRect !== 'function'
  ) {
    return false;
  }

  const cardRect = container.getBoundingClientRect();
  const fieldRect = fieldEl.getBoundingClientRect();
  if (!cardRect || !fieldRect || cardRect.height <= 0) return false;

  const safeBottomObstruction = Math.max(0, Number(bottomObstructionPx) || 0);
  const visibleTop = cardRect.top + topMarginPx;
  const visibleBottom = Math.max(visibleTop + 48, cardRect.bottom - safeBottomObstruction - bottomMarginPx);

  let delta = 0;
  if (fieldRect.bottom > visibleBottom) {
    delta = fieldRect.bottom - visibleBottom;
  } else if (fieldRect.top < visibleTop) {
    delta = fieldRect.top - visibleTop;
  }

  if (Math.abs(delta) < 2) return false;

  const maxScrollTop = Math.max(0, (container.scrollHeight || 0) - (container.clientHeight || 0));
  const nextTop = Math.max(0, Math.min(maxScrollTop > 0 ? maxScrollTop : Infinity, (container.scrollTop || 0) + delta));

  if (typeof container.scrollTo === 'function') {
    try {
      container.scrollTo({ top: nextTop, behavior: 'smooth' });
      return true;
    } catch {
      // fallback to direct scrollTop assignment
    }
  }
  container.scrollTop = nextTop;
  return true;
}
