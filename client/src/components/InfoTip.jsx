import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { trackTelemetryEvent } from '../utils/clientTelemetry.js';
import { getOverlayPortalRoot } from '../utils/portalRoot.js';
import {
  classifyContainerAxis,
  computeClampedPopoverLayout,
  computeInlineContainmentGuard,
  computePopoverVerticalFlip,
  computePortaledPopoverPosition,
  findContainmentBounds,
  findVerticalContainmentBounds
} from '../utils/viewportClamp.js';

const tipCloseHandlers = new Map();
const attrRefCounts = new WeakMap();

const EXCLUDED_ROW_GROUP_SELECTOR =
  '.modal-card, .modal-backdrop, .desktop-shell, .desktop-map-layout, .desktop-nav, body, html';
const EXCLUDED_ROW_ITEM_SELECTOR =
  '.modal-title, .modal-header, .modal-card, .modal-backdrop, .desktop-shell, .desktop-map-layout, .desktop-nav, .desktop-nearby-panel, .desktop-map-stage, body, html';

function retainDataAttr(el, attr, value) {
  if (!el || typeof el.setAttribute !== 'function') return () => {};
  let map = attrRefCounts.get(el);
  if (!map) {
    map = new Map();
    attrRefCounts.set(el, map);
  }
  const prev = map.get(attr) || 0;
  map.set(attr, prev + 1);
  el.setAttribute(attr, value);
  let released = false;
  return () => {
    if (released) return;
    released = true;
    const curMap = attrRefCounts.get(el);
    const cur = (curMap?.get(attr) || 1) - 1;
    if (cur <= 0) {
      curMap?.delete(attr);
      try {
        el.removeAttribute(attr);
      } catch {
        // ignore detached node errors
      }
    } else {
      curMap.set(attr, cur);
    }
  };
}

function findLayoutAncestor(el) {
  if (!el || typeof window === 'undefined') return null;
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const display = String(window.getComputedStyle(cur)?.display || '').trim().toLowerCase();
      if (display !== 'contents') return cur;
    } catch {
      return cur;
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Synchronously tags the enclosing layout parent/grandparent of an open inline InfoTip
 * according to their ACTUAL computed CSS layout axis (`row` vs `col` vs `grid` vs `block`).
 *
 * Crucially:
 * - Horizontal flex rows wrap cleanly and let narrow inline items widen across the row.
 * - Vertical flex columns (`flex-direction: column`) NEVER receive `flex-wrap: wrap`
 *   and their children NEVER receive `flex: 1 1 100%` (which means `height: 100%` on a
 *   column axis and previously shoved cards sideways into a second column!).
 */
export function applyInfoTipAxisAttributes(wrapEl) {
  if (!wrapEl || typeof window === 'undefined') return () => {};
  const layoutParent = findLayoutAncestor(wrapEl);
  if (!layoutParent) return () => {};

  const cleanups = [];
  let parentAxis = 'block';
  try {
    parentAxis = classifyContainerAxis(window.getComputedStyle(layoutParent));
  } catch {
    parentAxis = 'block';
  }

  const hostToken =
    parentAxis === 'flex-row'
      ? 'row'
      : parentAxis === 'flex-col'
        ? 'col'
        : parentAxis === 'grid'
          ? 'grid'
          : 'block';
  cleanups.push(retainDataAttr(layoutParent, 'data-infotip-host', hostToken));

  const layoutGrandparent = findLayoutAncestor(layoutParent);
  if (layoutGrandparent) {
    let grandAxis = 'block';
    try {
      grandAxis = classifyContainerAxis(window.getComputedStyle(layoutGrandparent));
    } catch {
      grandAxis = 'block';
    }
    if (grandAxis === 'flex-row') {
      let skipGroup = false;
      let skipItem = false;
      try {
        skipGroup =
          typeof layoutGrandparent.matches === 'function' &&
          layoutGrandparent.matches(EXCLUDED_ROW_GROUP_SELECTOR);
        skipItem =
          typeof layoutParent.matches === 'function' &&
          layoutParent.matches(EXCLUDED_ROW_ITEM_SELECTOR);
      } catch {
        skipGroup = false;
        skipItem = false;
      }
      if (!skipGroup) {
        cleanups.push(retainDataAttr(layoutGrandparent, 'data-infotip-row-group', '1'));
      }
      if (!skipItem) {
        cleanups.push(retainDataAttr(layoutParent, 'data-infotip-row-item', '1'));
      }
    }
  }

  return () => {
    for (let i = cleanups.length - 1; i >= 0; i -= 1) {
      cleanups[i]();
    }
  };
}

/**
 * Close any currently unfolded or open InfoTip across the page.
 */
export function closeAllInfoTips(exceptId = '') {
  for (const [otherId, closeFn] of tipCloseHandlers.entries()) {
    if (otherId !== exceptId) closeFn();
  }
}

/**
 * Returns true only when `scrollTarget` is an actual scrollable ancestor containing
 * `anchorEl` (and NOT inside `panelEl` itself). Prevents unrelated capture-phase scroll
 * events — such as `DesktopLiveActivityTicker` auto-scrolling every animation frame or
 * scrolling a sibling pane (e.g. `.gov-main` below `.gov-header`) — from closing an open InfoTip.
 */
export function isInfoTipScrollAncestor(scrollTarget, anchorEl, panelEl = null) {
  if (!scrollTarget || !anchorEl) return false;
  if (panelEl && typeof scrollTarget.nodeType === 'number' && panelEl.contains(scrollTarget)) {
    return false;
  }
  if (
    (typeof window !== 'undefined' && scrollTarget === window) ||
    (typeof document !== 'undefined' &&
      (scrollTarget === document ||
        scrollTarget === document.documentElement ||
        scrollTarget === document.body))
  ) {
    return true;
  }
  if (typeof scrollTarget.contains === 'function') {
    return scrollTarget !== anchorEl && scrollTarget.contains(anchorEl);
  }
  return false;
}

function findScrollParent(el) {
  if (!el || typeof window === 'undefined') return null;
  let cur = el.parentElement;
  while (cur && cur !== document.body && cur !== document.documentElement) {
    try {
      const style = window.getComputedStyle(cur);
      const oy = style.overflowY || style.overflow || '';
      if (/(auto|scroll|overlay)/.test(oy) && cur.scrollHeight > cur.clientHeight + 4) {
        return cur;
      }
    } catch {
      // ignore in restricted environments
    }
    cur = cur.parentElement;
  }
  return null;
}

/**
 * Clickable "i" button that unfolds concise details directly underneath the item by default
 * (`mode="inline"`), never overflowing off-screen. Automatically closes when another item is
 * selected, when clicking outside, on Escape, or when the user scrolls past it.
 * Use `mode="popover"` only inside fixed single-line toolbars (with automatic viewport clamping).
 */
export default function InfoTip({
  title = 'Details',
  children,
  align = 'left',
  mode = 'inline',
  className = ''
}) {
  const [open, setOpen] = useState(false);
  const [popoverLayout, setPopoverLayout] = useState({
    top: null,
    left: null,
    shiftX: 0,
    maxWidth: null,
    flipUp: false
  });
  const [inlineGuard, setInlineGuard] = useState({ needsClamp: false, shiftX: 0, maxWidth: null });
  const wrapRef = useRef(null);
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const repositionRef = useRef(null);
  const wasVisibleRef = useRef(false);
  const tipId = useId();
  const isInline = mode !== 'popover';

  // Clamp BOTH popover & inline InfoTips strictly inside enclosing modal & viewport bounds,
  // stamp axis-aware host attributes for inline tips before paint, and position portaled
  // fixed popovers relative to the anchor button so overflow:hidden parents never clip them.
  useLayoutEffect(() => {
    if (!open || !panelRef.current || typeof window === 'undefined') {
      repositionRef.current = null;
      setPopoverLayout({ top: null, left: null, shiftX: 0, maxWidth: null, flipUp: false });
      setInlineGuard({ needsClamp: false, shiftX: 0, maxWidth: null });
      return undefined;
    }

    let releaseAxes = null;
    const syncAxes = () => {
      releaseAxes?.();
      releaseAxes = isInline ? applyInfoTipAxisAttributes(wrapRef.current) : null;
    };

    const measure = () => {
      syncAxes();
      const el = panelRef.current;
      if (!el) return;
      // Temporarily reset any prior inline transform before measuring natural layout rect
      const prevTransform = el.style.transform;
      el.style.transform = '';
      const rect = el.getBoundingClientRect();
      el.style.transform = prevTransform;
      if (!rect || rect.width <= 0) return;

      if (isInline) {
        const bounds = findContainmentBounds(el, { margin: 10 });
        const next = computeInlineContainmentGuard({ panelRect: rect, bounds });
        setInlineGuard((prev) =>
          prev.needsClamp === next.needsClamp &&
          prev.shiftX === next.shiftX &&
          prev.maxWidth === next.maxWidth
            ? prev
            : next
        );
      } else {
        const anchor = btnRef.current || wrapRef.current || el;
        const btnRect = btnRef.current ? btnRef.current.getBoundingClientRect() : null;
        const hasRealAnchorRect = Boolean(
          btnRect &&
            (btnRect.width > 0 || btnRect.height > 0 || btnRect.top > 0 || btnRect.left > 0)
        );
        const bounds = findContainmentBounds(anchor, {
          margin: 10,
          ignoreOverflowClip: true
        });
        const vBounds = findVerticalContainmentBounds(anchor, {
          margin: 10,
          ignoreOverflowClip: true
        });

        let next;
        if (hasRealAnchorRect) {
          const pos = computePortaledPopoverPosition({
            btnRect,
            panelRect: rect,
            align,
            bounds,
            vBounds,
            gap: 7
          });
          next = { top: pos.top, left: pos.left, shiftX: 0, maxWidth: pos.maxWidth, flipUp: pos.flipUp };
        } else {
          // Synthetic unit-test DOM where only the popover rect is mocked (anchor rect is 0x0)
          const horiz = computeClampedPopoverLayout({ panelRect: rect, bounds });
          const flipUp = computePopoverVerticalFlip({
            btnRect,
            panelRect: rect,
            bounds: vBounds
          });
          next = { top: null, left: null, shiftX: horiz.shiftX, maxWidth: horiz.maxWidth, flipUp };
        }

        setPopoverLayout((prev) =>
          prev.top === next.top &&
          prev.left === next.left &&
          prev.shiftX === next.shiftX &&
          prev.maxWidth === next.maxWidth &&
          prev.flipUp === next.flipUp
            ? prev
            : next
        );
      }
    };

    repositionRef.current = measure;
    measure();
    window.addEventListener('resize', measure, { passive: true });
    return () => {
      repositionRef.current = null;
      window.removeEventListener('resize', measure);
      releaseAxes?.();
      releaseAxes = null;
    };
  }, [open, isInline, align]);

  useEffect(() => {
    if (!open) {
      wasVisibleRef.current = false;
      return undefined;
    }
    tipCloseHandlers.set(tipId, () => setOpen(false));

    // Use `click` (not `pointerdown`) so clicking a button/checkbox below an unfolded inline
    // InfoTip completes on its intended target before the panel collapses and shifts layout.
    const onOutsideClick = (e) => {
      const target = e.target;
      const inBtn = btnRef.current && btnRef.current.contains(target);
      const inPanel = panelRef.current && panelRef.current.contains(target);
      if (!inBtn && !inPanel) {
        setOpen(false);
      }
    };

    const onKeyDown = (e) => {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        if (typeof e.stopImmediatePropagation === 'function') {
          e.stopImmediatePropagation();
        }
        setOpen(false);
      }
    };

    const anchorEl = btnRef.current || panelRef.current;
    // Portaled popovers live inside #root (outside scrolling containers), so always resolve
    // scrollParent & IntersectionObserver against the anchor button for popovers.
    const scrollParent = findScrollParent(
      isInline ? panelRef.current || btnRef.current : btnRef.current || panelRef.current
    );
    const openWindowTop = window.scrollY || document.documentElement?.scrollTop || 0;
    const openWindowLeft = window.scrollX || document.documentElement?.scrollLeft || 0;
    const ancestorScrollOrigins = new WeakMap();
    if (anchorEl) {
      let cur = anchorEl.parentElement;
      while (cur && cur !== document.body && cur !== document.documentElement) {
        ancestorScrollOrigins.set(cur, {
          top: Number(cur.scrollTop) || 0,
          left: Number(cur.scrollLeft) || 0
        });
        cur = cur.parentElement;
      }
    }

    let observer = null;
    const observedTarget = isInline ? panelRef.current : btnRef.current || panelRef.current;
    if (typeof IntersectionObserver === 'function' && observedTarget) {
      observer = new IntersectionObserver(
        (entries) => {
          const entry = entries[0];
          if (!entry) return;
          if (entry.intersectionRatio >= 0.12) {
            wasVisibleRef.current = true;
          } else if (wasVisibleRef.current && entry.intersectionRatio < 0.08) {
            setOpen(false);
          }
        },
        { root: scrollParent || null, threshold: [0, 0.08, 0.12] }
      );
      observer.observe(observedTarget);
    }

    const onScroll = (e) => {
      const el = panelRef.current;
      const anchor = btnRef.current || el;
      if (!el || !anchor) return;

      const rawTarget = e?.target || window;
      // Ignore capture-phase scroll events from unrelated elements (e.g. DesktopLiveActivityTicker
      // auto-scrolling every frame, horizontal carousels, or sibling panes below a fixed header).
      if (!isInfoTipScrollAncestor(rawTarget, anchor, el)) return;

      const isRootScroll =
        rawTarget === window ||
        rawTarget === document ||
        rawTarget === document.documentElement ||
        rawTarget === document.body;

      let deltaY = 0;
      let deltaX = 0;
      let bounds;
      if (isRootScroll) {
        const curTop = window.scrollY || document.documentElement?.scrollTop || 0;
        const curLeft = window.scrollX || document.documentElement?.scrollLeft || 0;
        deltaY = Math.abs(curTop - openWindowTop);
        deltaX = Math.abs(curLeft - openWindowLeft);
        bounds = {
          top: 0,
          bottom: window.innerHeight || 800,
          left: 0,
          right: window.innerWidth || 1280
        };
      } else {
        const curTop = Number(rawTarget.scrollTop) || 0;
        const curLeft = Number(rawTarget.scrollLeft) || 0;
        const origin = ancestorScrollOrigins.get(rawTarget);
        if (!origin) {
          ancestorScrollOrigins.set(rawTarget, { top: curTop, left: curLeft });
          return;
        }
        deltaY = Math.abs(curTop - origin.top);
        deltaX = Math.abs(curLeft - origin.left);
        bounds =
          typeof rawTarget.getBoundingClientRect === 'function'
            ? rawTarget.getBoundingClientRect()
            : {
                top: 0,
                bottom: window.innerHeight || 800,
                left: 0,
                right: window.innerWidth || 1280
              };
      }

      const rect = el.getBoundingClientRect();
      const btnRect = btnRef.current ? btnRef.current.getBoundingClientRect() : rect;
      const hasVerticalRect = rect.height > 0;
      const hasBtnVerticalRect = btnRect.height > 0;
      const hasHorizontalRect = rect.width > 0;

      // Horizontal-only scroll on an enclosing ancestor: never trip vertical bounds checks;
      // only dismiss if scrolled horizontally out of view.
      if (deltaX >= 1 && deltaY < 1) {
        const scrolledPastHoriz =
          (hasHorizontalRect &&
            (rect.right <= bounds.left + 8 || rect.left >= bounds.right - 8)) ||
          deltaX >= 220;
        if (scrolledPastHoriz) {
          setOpen(false);
        } else if (!isInline) {
          repositionRef.current?.();
        }
        return;
      }

      // Vertical scroll (or window scroll whose rect moved outside viewport bounds):
      // close when the panel/button leaves the enclosing scroll container or moved >= 140px.
      const scrolledPastTop =
        (isInline && hasVerticalRect && rect.bottom <= bounds.top + 8) ||
        (hasBtnVerticalRect && btnRect.bottom <= bounds.top + 12) ||
        (!isInline && !hasBtnVerticalRect && hasVerticalRect && rect.bottom <= bounds.top + 8);
      const scrolledPastBottom =
        (isInline && hasVerticalRect && rect.top >= bounds.bottom - 8) ||
        (hasBtnVerticalRect && btnRect.top >= bounds.bottom - 12) ||
        (!isInline && !hasBtnVerticalRect && hasVerticalRect && rect.top >= bounds.bottom - 8);
      const scrolledPastItem = deltaY >= 140;
      if (scrolledPastTop || scrolledPastBottom || scrolledPastItem) {
        setOpen(false);
      } else if (!isInline) {
        repositionRef.current?.();
      }
    };

    document.addEventListener('click', onOutsideClick);
    document.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('scroll', onScroll, { passive: true });
    window.addEventListener('keydown', onKeyDown, true);

    return () => {
      tipCloseHandlers.delete(tipId);
      observer?.disconnect();
      document.removeEventListener('click', onOutsideClick);
      document.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('scroll', onScroll);
      window.removeEventListener('keydown', onKeyDown, true);
    };
  }, [open, tipId, isInline]);

  const toggleOpen = (e) => {
    e.preventDefault();
    e.stopPropagation();
    const next = !open;
    if (next) {
      closeAllInfoTips(tipId);
      trackTelemetryEvent('hud_help_friction', {
        tip_title: String(title || 'Details').slice(0, 80)
      });
    }
    setOpen(next);
  };

  const handleCloseClick = (e) => {
    e.preventDefault();
    e.stopPropagation();
    setOpen(false);
  };

  if (isInline) {
    return (
      <span
        ref={wrapRef}
        className={`info-tip-wrap is-inline ${className}`}
        onClick={(e) => e.stopPropagation()}
        onPointerDown={(e) => e.stopPropagation()}
      >
        <button
          ref={btnRef}
          type="button"
          className={`info-tip-btn ${open ? 'is-open' : ''}`}
          aria-label={`Info: ${title}`}
          aria-expanded={open}
          aria-controls={open ? tipId : undefined}
          title={title}
          onClick={toggleOpen}
        >
          i
        </button>
        {open && (
          <div
            ref={panelRef}
            id={tipId}
            role="tooltip"
            data-info-tip-mode="inline"
            className="info-tip-unfold"
            style={
              inlineGuard.needsClamp
                ? {
                    maxWidth: inlineGuard.maxWidth ? `${inlineGuard.maxWidth}px` : undefined,
                    transform: inlineGuard.shiftX
                      ? `translateX(${inlineGuard.shiftX}px)`
                      : undefined
                  }
                : undefined
            }
          >
            <div className="info-tip-header">
              <strong>{title}</strong>
              <button
                type="button"
                className="info-tip-close"
                aria-label={`Close ${title} tooltip`}
                onClick={handleCloseClick}
              >
                ✕
              </button>
            </div>
            <div className="info-tip-body">{children}</div>
          </div>
        )}
      </span>
    );
  }

  const portalRoot = open ? getOverlayPortalRoot() : null;
  const variantClasses = String(className || '')
    .trim()
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => `from-${tok}`)
    .join(' ');
  const isFixedPositioned = popoverLayout.top !== null && popoverLayout.left !== null;

  const popoverNode = open ? (
    <div
      ref={panelRef}
      id={tipId}
      role="tooltip"
      data-info-tip-mode="popover"
      data-infotip-portaled={portalRoot ? 'true' : 'false'}
      className={[
        'info-tip-popover',
        `align-${align}`,
        portalRoot ? 'is-portaled' : '',
        popoverLayout.flipUp ? 'is-flipped-up' : '',
        variantClasses
      ]
        .filter(Boolean)
        .join(' ')}
      style={{
        ...(isFixedPositioned
          ? { top: `${popoverLayout.top}px`, left: `${popoverLayout.left}px`, right: 'auto', bottom: 'auto' }
          : {}),
        ...(popoverLayout.maxWidth ? { maxWidth: `${popoverLayout.maxWidth}px` } : {}),
        ...(popoverLayout.shiftX ? { transform: `translateX(${popoverLayout.shiftX}px)` } : {})
      }}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="info-tip-header">
        <strong>{title}</strong>
        <button
          type="button"
          className="info-tip-close"
          aria-label={`Close ${title} tooltip`}
          onClick={handleCloseClick}
        >
          ✕
        </button>
      </div>
      <div className="info-tip-body">{children}</div>
    </div>
  ) : null;

  return (
    <span
      ref={wrapRef}
      className={`info-tip-wrap ${className}`}
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <button
        ref={btnRef}
        type="button"
        className={`info-tip-btn ${open ? 'is-open' : ''}`}
        aria-label={`Info: ${title}`}
        aria-expanded={open}
        aria-controls={open ? tipId : undefined}
        title={title}
        onClick={toggleOpen}
      >
        i
      </button>
      {popoverNode ? (portalRoot ? createPortal(popoverNode, portalRoot) : popoverNode) : null}
    </span>
  );
}
