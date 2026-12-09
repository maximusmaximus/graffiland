/**
 * Viewport & modal-container horizontal containment math for InfoTip and floating panels.
 * Ensures unfolded inline panels and popovers NEVER overflow off the edge of a modal,
 * sidebar, drawer, or mobile viewport.
 */

const BOUNDING_CONTAINER_SELECTOR =
  '.modal-card, .profile-modal-body, .desktop-side-panel, .desktop-nearby-panel, .desktop-nearby-list, .land-builder-panel, .land-editor-card, .plot-details-drawer, .gov-main, .spray-guide-card, .direct-link-intro-card, .welcome-card, .chat-drawer, .mobile-map-sheet, [role="dialog"]';

/**
 * Classifies a container's computed CSS layout axis so InfoTip only applies
 * row-wrapping (`flex-wrap: wrap` / `flex: 1 1 100%`) to horizontal flex rows
 * and NEVER explodes vertical (`flex-direction: column`) containers sideways
 * or stretches items to 100% height.
 *
 * @param {{ display?: string, flexDirection?: string } | CSSStyleDeclaration | null} style
 * @returns {'flex-row' | 'flex-col' | 'grid' | 'block'}
 */
export function classifyContainerAxis(style) {
  const display = String(style?.display || '').trim().toLowerCase();
  if (display === 'flex' || display === 'inline-flex') {
    const dir = String(style?.flexDirection || 'row').trim().toLowerCase();
    return dir.startsWith('column') ? 'flex-col' : 'flex-row';
  }
  if (display === 'grid' || display === 'inline-grid') {
    return 'grid';
  }
  return 'block';
}

/**
 * Finds enclosing vertical bounds `[top, bottom]` for popover vertical flip checks.
 *
 * @param {Element | null} el
 * @param {{ margin?: number, viewportHeight?: number }} [options]
 * @returns {{ top: number, bottom: number }}
 */
export function findVerticalContainmentBounds(el, { margin = 10, viewportHeight } = {}) {
  const vh =
    Number.isFinite(Number(viewportHeight)) && Number(viewportHeight) > 0
      ? Number(viewportHeight)
      : typeof window !== 'undefined'
        ? Number(window.innerHeight || 0)
        : 0;

  let top = margin;
  let bottom = vh > margin * 2 ? vh - margin : Math.max(vh, 320);

  if (!el || typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
    return { top, bottom };
  }

  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const style = window.getComputedStyle(cur);
      const oy = String(style?.overflowY || style?.overflow || '').toLowerCase();
      if (/(hidden|clip|auto|scroll)/.test(oy)) {
        const rect = cur.getBoundingClientRect();
        if (rect && rect.height > 0) {
          top = Math.max(top, rect.top + 6);
          bottom = Math.min(bottom, rect.bottom - 6);
        }
      }
    } catch {
      // Ignore restricted DOM environments
    }
    cur = cur.parentElement;
  }

  if (bottom <= top + 80) {
    top = margin;
    bottom = Math.max(top + 120, vh > margin * 2 ? vh - margin : 320);
  }

  return { top: Math.round(top), bottom: Math.round(bottom) };
}

/**
 * Returns true when a downward popover would clip past the bottom boundary AND
 * there is enough room above the anchor button to flip upward cleanly.
 *
 * @param {{
 *   btnRect: { top: number, bottom: number },
 *   panelRect: { height: number },
 *   bounds: { top: number, bottom: number },
 *   gap?: number
 * }} params
 */
export function computePopoverVerticalFlip({ btnRect, panelRect, bounds, gap = 7 }) {
  if (!btnRect || !panelRect || !bounds) return false;
  const h = Number(panelRect.height || 0);
  if (!(h > 0) || !(bounds.bottom > bounds.top)) return false;
  const bottomIfDown = Number(btnRect.bottom || 0) + gap + h;
  const topIfUp = Number(btnRect.top || 0) - gap - h;
  return bottomIfDown > bounds.bottom + 2 && topIfUp >= bounds.top - 2;
}

/**
 * Finds the tightest horizontal bounds `[left, right]` enclosing `el` by intersecting
 * the browser viewport with any ancestor dialog/card/clipping container.
 *
 * @param {Element | null} el
 * @param {{ margin?: number, viewportWidth?: number }} [options]
 * @returns {{ left: number, right: number, maxWidth: number }}
 */
export function findContainmentBounds(el, { margin = 10, viewportWidth } = {}) {
  const vw =
    Number.isFinite(Number(viewportWidth)) && Number(viewportWidth) > 0
      ? Number(viewportWidth)
      : typeof window !== 'undefined'
        ? Number(window.innerWidth || 0)
        : 0;

  let left = margin;
  let right = vw > margin * 2 ? vw - margin : Math.max(vw, 320);

  if (!el || typeof window === 'undefined' || typeof el.getBoundingClientRect !== 'function') {
    return {
      left,
      right,
      maxWidth: Math.max(160, Math.floor(right - left))
    };
  }

  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const isNamedContainer =
        typeof cur.matches === 'function' && cur.matches(BOUNDING_CONTAINER_SELECTOR);
      const style = window.getComputedStyle(cur);
      const ox = String(style?.overflowX || style?.overflow || '').toLowerCase();
      const clipsX = /(hidden|clip|auto|scroll)/.test(ox);

      if (isNamedContainer || clipsX) {
        const rect = cur.getBoundingClientRect();
        if (rect && rect.width > 0) {
          const padLeft = Math.max(6, parseFloat(style?.paddingLeft || '0') || 6);
          const padRight = Math.max(6, parseFloat(style?.paddingRight || '0') || 6);
          const innerLeft = rect.left + Math.min(padLeft, 16);
          const innerRight = rect.right - Math.min(padRight, 16);
          if (innerRight - innerLeft >= 140) {
            left = Math.max(left, innerLeft);
            right = Math.min(right, innerRight);
          }
        }
      }
    } catch {
      // Ignore restricted DOM environments
    }
    cur = cur.parentElement;
  }

  if (right <= left + 120) {
    left = margin;
    right = Math.max(left + 160, vw > margin * 2 ? vw - margin : 320);
  }

  return {
    left: Math.round(left),
    right: Math.round(right),
    maxWidth: Math.max(160, Math.floor(right - left))
  };
}

/**
 * Computes horizontal shift and safe maxWidth for a `mode="popover"` overlay so it stays
 * strictly inside `bounds`.
 *
 * @param {{
 *   panelRect: { left: number, right: number, width: number },
 *   bounds: { left: number, right: number, maxWidth: number }
 * }} params
 */
export function computeClampedPopoverLayout({ panelRect, bounds }) {
  if (!panelRect || !bounds || !(panelRect.width > 0) || !(bounds.maxWidth > 0)) {
    return { shiftX: 0, maxWidth: bounds?.maxWidth || null };
  }

  const maxWidth = Math.max(160, Math.floor(bounds.maxWidth));
  const effectiveWidth = Math.min(panelRect.width, maxWidth);
  const projectedRight = panelRect.left + effectiveWidth;

  let shiftX = 0;
  if (projectedRight > bounds.right) {
    shiftX = bounds.right - projectedRight;
  }
  if (panelRect.left + shiftX < bounds.left) {
    shiftX += bounds.left - (panelRect.left + shiftX);
  }

  return {
    shiftX: Math.round(shiftX),
    maxWidth
  };
}

/**
 * Runtime safety guard for `mode="inline"` unfolded InfoTips.
 * If an inline InfoTip ever sits inside a narrow/nowrap flex container that pushes it past
 * `bounds.right` or `bounds.left`, returns an explicit `maxWidth` & `shiftX` clamp so it
 * stays 100% visible inside the enclosing dialog/viewport.
 *
 * @param {{
 *   panelRect: { left: number, right: number, width: number },
 *   bounds: { left: number, right: number, maxWidth: number }
 * }} params
 */
export function computeInlineContainmentGuard({ panelRect, bounds }) {
  if (!panelRect || !bounds || !(panelRect.width > 0) || !(bounds.maxWidth > 0)) {
    return { needsClamp: false, maxWidth: null, shiftX: 0 };
  }

  const overflowsRight = panelRect.right > bounds.right + 1;
  const overflowsLeft = panelRect.left < bounds.left - 1;
  if (!overflowsRight && !overflowsLeft) {
    return { needsClamp: false, maxWidth: null, shiftX: 0 };
  }

  const maxWidth = Math.max(160, Math.floor(bounds.maxWidth));
  const effectiveWidth = Math.min(panelRect.width, maxWidth);
  let shiftX = 0;
  if (panelRect.left + effectiveWidth > bounds.right) {
    shiftX = bounds.right - (panelRect.left + effectiveWidth);
  }
  if (panelRect.left + shiftX < bounds.left) {
    shiftX += bounds.left - (panelRect.left + shiftX);
  }

  return {
    needsClamp: true,
    maxWidth,
    shiftX: Math.round(shiftX)
  };
}
