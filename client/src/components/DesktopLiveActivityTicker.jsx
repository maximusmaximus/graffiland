import React, { useEffect, useMemo, useRef, useState } from 'react';
import { formatRelativeActivityTime } from '../../../shared/activityFeed.mjs';
import XeroIcon from './XeroIcon.jsx';

/**
 * Live scrollable game-actions ticker for the Desktop top navigation bar.
 * Sits between the brand logo (left) and action buttons (right), framed by
 * left and right edge gradients. Auto-scrolls smoothly while allowing users to
 * scroll freely (wheel, scrollbar, or drag) and click directly into any actor's
 * profile or the corresponding Virtual Land / artwork.
 */
export default function DesktopLiveActivityTicker({
  actions = [],
  onOpenProfile = null,
  onOpenLand = null,
  onOpenSculpture = null
}) {
  const scrollerRef = useRef(null);
  const pausedUntilRef = useRef(0);
  const isHoveredRef = useRef(false);
  const isFocusedRef = useRef(false);
  const dragStateRef = useRef({ active: false, startX: 0, startScrollLeft: 0, moved: false });
  const [isDragging, setIsDragging] = useState(false);
  const [nowMs, setNowMs] = useState(() => Date.now());

  const safeActions = useMemo(
    () => (Array.isArray(actions) ? actions.filter((item) => item && item.id) : []),
    [actions]
  );

  // Update relative timestamps once per minute
  useEffect(() => {
    const timer = setInterval(() => setNowMs(Date.now()), 60000);
    return () => clearInterval(timer);
  }, []);

  // Gentle auto-scroll loop that pauses on hover/focus/drag/wheel and respects reduced-motion
  useEffect(() => {
    if (safeActions.length < 2) return undefined;
    if (
      typeof window === 'undefined' ||
      typeof window.requestAnimationFrame !== 'function'
    ) {
      return undefined;
    }
    const reducedMotion =
      typeof window.matchMedia === 'function' &&
      window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    if (reducedMotion) return undefined;

    let rafId = 0;
    let lastTs = 0;
    let accum = 0;
    const speedPxPerSec = 26;

    const tick = (ts) => {
      rafId = window.requestAnimationFrame(tick);
      if (!lastTs) {
        lastTs = ts;
        return;
      }
      const dt = Math.min(80, Math.max(0, ts - lastTs));
      lastTs = ts;

      const el = scrollerRef.current;
      if (!el) return;
      const maxScroll = el.scrollWidth - el.clientWidth;
      if (maxScroll <= 12) return;
      if (
        isHoveredRef.current ||
        isFocusedRef.current ||
        dragStateRef.current.active ||
        Date.now() < pausedUntilRef.current
      ) {
        return;
      }

      accum += (speedPxPerSec * dt) / 1000;
      if (accum >= 1) {
        const step = Math.floor(accum);
        accum -= step;
        if (el.scrollLeft + step >= maxScroll - 1) {
          el.scrollLeft = 0;
        } else {
          el.scrollLeft += step;
        }
      }
    };

    rafId = window.requestAnimationFrame(tick);
    return () => {
      if (rafId) window.cancelAnimationFrame(rafId);
    };
  }, [safeActions.length]);

  const pauseAutoScroll = (ms = 2600) => {
    pausedUntilRef.current = Math.max(pausedUntilRef.current, Date.now() + ms);
  };

  const handleWheel = (e) => {
    const el = scrollerRef.current;
    if (!el) return;
    const maxScroll = el.scrollWidth - el.clientWidth;
    if (maxScroll <= 0) return;
    const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
    if (delta !== 0) {
      e.preventDefault();
      el.scrollLeft += delta;
      pauseAutoScroll(3200);
    }
  };

  const handlePointerDown = (e) => {
    if (e.button !== 0) return;
    // Allow direct clicks on links/buttons without starting drag immediately
    const el = scrollerRef.current;
    if (!el) return;
    dragStateRef.current = {
      active: true,
      startX: e.clientX,
      startScrollLeft: el.scrollLeft,
      moved: false
    };
  };

  const handlePointerMove = (e) => {
    const st = dragStateRef.current;
    if (!st.active) return;
    const el = scrollerRef.current;
    if (!el) return;
    const dx = e.clientX - st.startX;
    if (!st.moved && Math.abs(dx) > 6) {
      st.moved = true;
      setIsDragging(true);
    }
    if (st.moved) {
      el.scrollLeft = st.startScrollLeft - dx;
      pauseAutoScroll(3200);
    }
  };

  const endPointerDrag = () => {
    if (!dragStateRef.current.active) return;
    const wasMoved = dragStateRef.current.moved;
    dragStateRef.current.active = false;
    if (wasMoved) {
      setIsDragging(false);
      // Clear moved flag right after click phase so dragged releases don't trigger accidental clicks
      setTimeout(() => {
        dragStateRef.current.moved = false;
      }, 40);
    }
  };

  const handleActorClick = (e, item) => {
    e.stopPropagation();
    if (dragStateRef.current.moved) return;
    if (item.actorProfileId && typeof onOpenProfile === 'function') {
      onOpenProfile(item.actorProfileId);
    } else if (item.parcelId && typeof onOpenLand === 'function') {
      onOpenLand(item);
    }
  };

  const handleTargetClick = (e, item) => {
    e.stopPropagation();
    if (dragStateRef.current.moved) return;
    // Prefer opening the linked land or sculpture depending on action type
    if (item.sculptureId && typeof onOpenSculpture === 'function') {
      onOpenSculpture(item);
      return;
    }
    if (item.parcelId && typeof onOpenLand === 'function') {
      onOpenLand(item);
      return;
    }
    if (item.actorProfileId && typeof onOpenProfile === 'function') {
      onOpenProfile(item.actorProfileId);
    }
  };

  const handleLandPillClick = (e, item) => {
    e.stopPropagation();
    if (dragStateRef.current.moved) return;
    if (item.parcelId && typeof onOpenLand === 'function') {
      onOpenLand(item);
    }
  };

  return (
    <div
      className="desktop-activity-ticker"
      data-testid="desktop-live-activity-ticker"
      aria-label="Live game activity feed"
      onMouseEnter={() => {
        isHoveredRef.current = true;
      }}
      onMouseLeave={() => {
        isHoveredRef.current = false;
        endPointerDrag();
      }}
      onFocusCapture={() => {
        isFocusedRef.current = true;
      }}
      onBlurCapture={() => {
        isFocusedRef.current = false;
      }}
    >
      <div
        className="desktop-activity-fade is-left"
        data-testid="desktop-activity-fade-left"
        aria-hidden="true"
      />
      <div
        className="desktop-activity-fade is-right"
        data-testid="desktop-activity-fade-right"
        aria-hidden="true"
      />

      <div
        ref={scrollerRef}
        className={`desktop-activity-scroller ${isDragging ? 'is-dragging' : ''}`}
        data-testid="desktop-activity-scroller"
        onWheel={handleWheel}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={endPointerDrag}
        onPointerCancel={endPointerDrag}
        onScroll={() => pauseAutoScroll(2200)}
      >
        <div className="desktop-activity-track">
          <span className="desktop-activity-live-pill" title="Live SPRAY.LAND game actions">
            <span className="desktop-activity-live-dot" aria-hidden="true" />
            LIVE
          </span>

          {safeActions.length === 0 ? (
            <span className="desktop-activity-empty">
              Recent sprays, lands, quests &amp; trades appear live here
            </span>
          ) : (
            safeActions.map((item) => {
              const relTime = formatRelativeActivityTime(item.createdAt, nowMs);
              const showSeparateLandLink =
                Boolean(item.parcelId && item.parcelName && item.sculptureId) &&
                item.parcelName.toLowerCase() !== String(item.targetName || '').toLowerCase();

              return (
                <div
                  key={item.id}
                  className={`desktop-activity-item is-type-${item.type}`}
                  data-testid="desktop-activity-item"
                  data-activity-type={item.type}
                >
                  <span className="desktop-activity-icon" aria-hidden="true">
                    <XeroIcon emoji={item.icon || '✨'} size={13} />
                  </span>

                  {item.actorProfileId ? (
                    <button
                      type="button"
                      className="desktop-activity-link is-actor"
                      data-testid="desktop-activity-actor-btn"
                      onClick={(e) => handleActorClick(e, item)}
                      title={`View ${item.actorHandle}'s profile`}
                    >
                      {item.actorHandle}
                    </button>
                  ) : (
                    <span className="desktop-activity-actor-text">{item.actorHandle}</span>
                  )}

                  <span className="desktop-activity-verb">{item.verb}</span>

                  <button
                    type="button"
                    className="desktop-activity-link is-target"
                    data-testid="desktop-activity-target-btn"
                    onClick={(e) => handleTargetClick(e, item)}
                    title={
                      item.sculptureId
                        ? `Open "${item.targetName}" on ${item.parcelName || 'Virtual Land'}`
                        : `Jump to ${item.parcelName || item.targetName}`
                    }
                  >
                    {item.targetName || item.parcelName || 'Virtual Land'}
                  </button>

                  {showSeparateLandLink && (
                    <>
                      <span className="desktop-activity-verb">in</span>
                      <button
                        type="button"
                        className="desktop-activity-link is-land"
                        data-testid="desktop-activity-land-btn"
                        onClick={(e) => handleLandPillClick(e, item)}
                        title={`Visit ${item.parcelName}`}
                      >
                        {item.parcelName}
                      </button>
                    </>
                  )}

                  {item.detail && (
                    <span className="desktop-activity-detail mono">{item.detail}</span>
                  )}

                  {relTime && (
                    <span className="desktop-activity-time mono">{relTime}</span>
                  )}
                </div>
              );
            })
          )}
        </div>
      </div>
    </div>
  );
}
