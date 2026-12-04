import React, { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';

/**
 * Single-line callout title that stays static when it fits cleanly, and smoothly
 * scrolls back-and-forth (ping-pong marquee) whenever its text overflows the
 * available label width so users can read the full artwork title without ellipses cutting it off.
 */
export default function ScrollingCalloutTitle({
  text = '',
  className = '',
  estimatedOverflowPx = 0
}) {
  const wrapRef = useRef(null);
  const trackRef = useRef(null);
  const [scrollState, setScrollState] = useState(() => {
    const est = Math.max(0, Math.round(Number(estimatedOverflowPx) || 0));
    return est > 2
      ? { scrolling: true, distPx: est + 8, durationSec: Math.max(4.5, Math.min(16, est / 28 + 2.8)) }
      : { scrolling: false, distPx: 0, durationSec: 0 };
  });

  const measure = useCallback(() => {
    const wrapEl = wrapRef.current;
    const trackEl = trackRef.current;
    if (!wrapEl || !trackEl) return;
    const containerW = wrapEl.clientWidth || 0;
    const contentW = trackEl.scrollWidth || 0;

    let overflow = 0;
    if (containerW > 0 && contentW > 0) {
      overflow = contentW > containerW + 2 ? Math.ceil(contentW - containerW) + 8 : 0;
    } else if (Number(estimatedOverflowPx) > 2) {
      overflow = Math.ceil(Number(estimatedOverflowPx)) + 8;
    }

    if (overflow > 2) {
      const durationSec = Math.round(Math.max(4.5, Math.min(16, overflow / 28 + 2.8)) * 10) / 10;
      setScrollState((prev) =>
        prev.scrolling && prev.distPx === overflow && prev.durationSec === durationSec
          ? prev
          : { scrolling: true, distPx: overflow, durationSec }
      );
    } else {
      setScrollState((prev) =>
        !prev.scrolling && prev.distPx === 0
          ? prev
          : { scrolling: false, distPx: 0, durationSec: 0 }
      );
    }
  }, [estimatedOverflowPx]);

  useLayoutEffect(() => {
    measure();
  }, [measure, text]);

  useEffect(() => {
    const wrapEl = wrapRef.current;
    if (!wrapEl || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(() => measure());
    ro.observe(wrapEl);
    if (trackRef.current) ro.observe(trackRef.current);
    return () => ro.disconnect();
  }, [measure]);

  const isScrolling = scrollState.scrolling;

  return (
    <span
      ref={wrapRef}
      className={`callout-marquee-wrap ${isScrolling ? 'is-scrolling' : ''} ${className}`.trim()}
      data-scrolling={isScrolling ? 'true' : 'false'}
      style={
        isScrolling
          ? {
              '--callout-scroll-dist': `-${scrollState.distPx}px`,
              '--callout-scroll-duration': `${scrollState.durationSec}s`
            }
          : undefined
      }
    >
      <span ref={trackRef} className="callout-marquee-track">
        {text}
      </span>
    </span>
  );
}
