import React, { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { trackTelemetryEvent } from '../utils/clientTelemetry.js';
import {
  computeClampedPopoverLayout,
  computeInlineContainmentGuard,
  findContainmentBounds
} from '../utils/viewportClamp.js';

const tipCloseHandlers = new Map();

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
  const [popoverLayout, setPopoverLayout] = useState({ shiftX: 0, maxWidth: null });
  const [inlineGuard, setInlineGuard] = useState({ needsClamp: false, shiftX: 0, maxWidth: null });
  const btnRef = useRef(null);
  const panelRef = useRef(null);
  const wasVisibleRef = useRef(false);
  const tipId = useId();
  const isInline = mode !== 'popover';

  // Clamp BOTH popover & inline InfoTips strictly inside enclosing modal & viewport bounds
  // so no tooltip or unfolded card can ever clip off-screen or create horizontal scrollbars.
  useLayoutEffect(() => {
    if (!open || !panelRef.current || typeof window === 'undefined') {
      setPopoverLayout({ shiftX: 0, maxWidth: null });
      setInlineGuard({ needsClamp: false, shiftX: 0, maxWidth: null });
      return undefined;
    }

    const measure = () => {
      const el = panelRef.current;
      if (!el) return;
      // Temporarily reset any prior inline transform before measuring natural layout rect
      const prevTransform = el.style.transform;
      el.style.transform = '';
      const rect = el.getBoundingClientRect();
      el.style.transform = prevTransform;
      if (!rect || rect.width <= 0) return;

      const bounds = findContainmentBounds(el, { margin: 10 });
      if (isInline) {
        const next = computeInlineContainmentGuard({ panelRect: rect, bounds });
        setInlineGuard((prev) =>
          prev.needsClamp === next.needsClamp &&
          prev.shiftX === next.shiftX &&
          prev.maxWidth === next.maxWidth
            ? prev
            : next
        );
      } else {
        const next = computeClampedPopoverLayout({ panelRect: rect, bounds });
        setPopoverLayout((prev) =>
          prev.shiftX === next.shiftX && prev.maxWidth === next.maxWidth ? prev : next
        );
      }
    };

    measure();
    window.addEventListener('resize', measure, { passive: true });
    return () => window.removeEventListener('resize', measure);
  }, [open, isInline]);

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
    const scrollParent = findScrollParent(panelRef.current || btnRef.current);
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
    if (typeof IntersectionObserver === 'function' && panelRef.current) {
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
      observer.observe(panelRef.current);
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
        }
        return;
      }

      // Vertical scroll (or window scroll whose rect moved outside viewport bounds):
      // close when the panel/button leaves the enclosing scroll container or moved >= 140px.
      const scrolledPastTop =
        (hasVerticalRect && rect.bottom <= bounds.top + 8) ||
        (hasBtnVerticalRect && btnRect.bottom <= bounds.top + 12);
      const scrolledPastBottom = hasVerticalRect && rect.top >= bounds.bottom - 8;
      const scrolledPastItem = deltaY >= 140;
      if (scrolledPastTop || scrolledPastBottom || scrolledPastItem) {
        setOpen(false);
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
  }, [open, tipId]);

  const toggleOpen = (e) => {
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

  if (isInline) {
    return (
      <span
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
                onClick={() => setOpen(false)}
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

  return (
    <span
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
      {open && (
        <div
          ref={panelRef}
          id={tipId}
          role="tooltip"
          data-info-tip-mode="popover"
          className={`info-tip-popover align-${align}`}
          style={{
            ...(popoverLayout.maxWidth ? { maxWidth: `${popoverLayout.maxWidth}px` } : {}),
            ...(popoverLayout.shiftX
              ? { transform: `translateX(${popoverLayout.shiftX}px)` }
              : {})
          }}
        >
          <div className="info-tip-header">
            <strong>{title}</strong>
            <button
              type="button"
              className="info-tip-close"
              aria-label={`Close ${title} tooltip`}
              onClick={() => setOpen(false)}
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
