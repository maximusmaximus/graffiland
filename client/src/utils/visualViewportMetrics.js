function positiveFinite(val) {
  const n = Number(val);
  return Number.isFinite(n) && n > 0 ? n : 0;
}

function minPositive(...vals) {
  let out = 0;
  for (const raw of vals) {
    const n = positiveFinite(raw);
    if (n > 0 && (out === 0 || n < out)) {
      out = n;
    }
  }
  return out;
}

/**
 * Computes live full-screen layout dimensions aligned to the browser's visual viewport,
 * keeping mobile chat feeds and bottom composers cleanly above virtual keyboards on
 * iOS Safari (`visualViewport.height` + `offsetTop`), Android Chrome/Samsung Internet
 * (`interactive-widget=resizes-content` where `window.innerHeight` / `clientHeight` shrink),
 * and Chrome Android bottom-address-bar builds where `visualViewport.height` can lag stale.
 *
 * @param {{ innerHeight?: number, innerWidth?: number, document?: { documentElement?: { clientHeight?: number, clientWidth?: number } }, visualViewport?: { height?: number, width?: number, offsetTop?: number, offsetLeft?: number } | null } | null} win
 * @param {{ baselineHeight?: number, inputFocused?: boolean, doc?: { documentElement?: { clientHeight?: number } } | null }} [opts]
 * @returns {{
 *   top: number,
 *   left: number,
 *   width: number,
 *   height: number,
 *   keyboardInset: number,
 *   keyboardOpen: boolean,
 *   compact: boolean
 * }}
 */
export function computeVisualViewportLayout(
  win,
  { baselineHeight = 0, inputFocused = false, doc = null } = {}
) {
  const innerHeight = positiveFinite(win?.innerHeight);
  const innerWidth = positiveFinite(win?.innerWidth);
  const docEl = doc?.documentElement || win?.document?.documentElement || null;
  const rawDocClientHeight = positiveFinite(docEl?.clientHeight);
  // Ignore unexpanded/stub documentElement heights (<160px, e.g., JSDOM 0px) while
  // honoring real browser layout-viewport shrinks when window.innerHeight/visualViewport lag.
  const docClientHeight = rawDocClientHeight >= 160 ? rawDocClientHeight : 0;
  const layoutHeight = minPositive(innerHeight, docClientHeight);
  const vv = win?.visualViewport || null;

  const rawVvHeight = positiveFinite(vv?.height);
  const rawVvWidth = positiveFinite(vv?.width);
  const rawVvTop = positiveFinite(vv?.offsetTop);
  const rawVvLeft = positiveFinite(vv?.offsetLeft);

  // Pick the tightest positive height between visualViewport and layout viewport so
  // both iOS resizes-visual (vv < innerHeight) and Android resizes-content with stale
  // visualViewport (innerHeight/clientHeight < vv) immediately shrink above the keyboard.
  const height = Math.round(minPositive(rawVvHeight, layoutHeight));
  const width = Math.round(minPositive(rawVvWidth, innerWidth));
  const top = rawVvTop > 0 ? Math.round(rawVvTop) : 0;
  const left = rawVvLeft > 0 ? Math.round(rawVvLeft) : 0;

  const safeBaseline = Math.max(
    positiveFinite(baselineHeight),
    innerHeight,
    rawVvHeight,
    height
  );

  // Keyboard height covers both resizes-visual (iOS Safari: vv.height shrinks while innerHeight stays fixed)
  // and resizes-content (Android Chrome: innerHeight/clientHeight shrinks relative to baseline height).
  const keyboardInset = height > 0 ? Math.max(0, Math.round(safeBaseline - height)) : 0;
  const keyboardOpen =
    keyboardInset >= 110 || (Boolean(inputFocused) && height > 0 && height <= 500);
  const compact = keyboardOpen || (height > 0 && height <= 520);

  return {
    top,
    left,
    width,
    height,
    keyboardInset,
    keyboardOpen,
    compact
  };
}

/**
 * Detects touch-first handheld mobile viewports (excluding desktops, fine-pointer laptops
 * with touchscreens, and large tablets) where focusing a text field opens a soft IME keyboard.
 */
export function isCoarseTouchMobileViewport(
  win = typeof window !== 'undefined' ? window : null,
  nav = typeof navigator !== 'undefined' ? navigator : null
) {
  if (!win) return false;
  const w = positiveFinite(win.visualViewport?.width) || positiveFinite(win.innerWidth);
  const h = positiveFinite(win.visualViewport?.height) || positiveFinite(win.innerHeight);
  if (w <= 0 || h <= 0) return false;
  const minDim = Math.min(w, h);
  if (minDim > 640 || w > 960) return false;

  if (typeof win.matchMedia === 'function') {
    try {
      const coarse = win.matchMedia('(pointer: coarse)')?.matches;
      const fine = win.matchMedia('(pointer: fine)')?.matches;
      if (coarse) return true;
      if (fine) return false;
    } catch {
      // fall through to maxTouchPoints check
    }
  }
  return Number(nav?.maxTouchPoints || 0) > 0;
}

/**
 * Last-resort keyboard safety lift for mobile browsers/WebViews (e.g. Android Chrome with
 * Bottom Address Bar + Samsung Keyboard, or embedded WebViews) where ALL native resize APIs
 * (`visualViewport`, `innerHeight`, `clientHeight`, CSS `100dvh`, `navigator.virtualKeyboard`,
 * and `env(keyboard-inset-height)`) report zero shrink while a bottom chat input is focused.
 *
 * Returns 0 on desktop, tablets, whenever the input is not focused, or whenever ANY native
 * browser resize / VirtualKeyboard / CSS signal already accounted for the keyboard.
 */
export function computeFallbackKeyboardInset({
  baselineHeight = 0,
  viewportWidth = 0,
  viewportHeight = 0,
  isCoarseTouch = false,
  inputFocused = false,
  hasObservedNativeResize = false,
  viewportShrunk = false,
  vkInsetHeight = 0,
  cssViewportShrunk = false,
  cssEnvInsetPx = 0
} = {}) {
  if (!inputFocused || !isCoarseTouch) return 0;
  if (
    hasObservedNativeResize ||
    viewportShrunk ||
    positiveFinite(vkInsetHeight) >= 80 ||
    cssViewportShrunk ||
    positiveFinite(cssEnvInsetPx) >= 80
  ) {
    return 0;
  }

  const w = positiveFinite(viewportWidth);
  const h = positiveFinite(viewportHeight);
  const refH = Math.max(positiveFinite(baselineHeight), h);
  if (w <= 0 || h < 300) return 0;
  const minDim = Math.min(w, h);
  if (minDim > 640 || w > 960) return 0;

  const isLandscape = w > h;
  const desired = isLandscape
    ? Math.round(Math.min(230, Math.max(150, refH * 0.45)))
    : Math.round(Math.min(420, Math.max(290, refH * 0.44)));

  // Always preserve at least 210px for header + tabs + message feed + composer.
  const maxSafeLift = Math.max(0, Math.round(h - 210));
  return Math.min(desired, maxSafeLift);
}
