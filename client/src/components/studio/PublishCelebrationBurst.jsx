import React, { useEffect, useState } from 'react';
import { createPortal } from 'react-dom';
import { getOverlayPortalRoot } from '../../utils/portalRoot.js';
import BrandLogo from '../BrandLogo.jsx';

export const PUBLISH_CELEBRATION_DURATION_MS = 1250;

const CONFETTI_COLORS = [
  '#00f5d4',
  '#ff3e7f',
  '#ffd166',
  '#38bdf8',
  '#a78bfa',
  '#4ade80',
  '#fb7185'
];

// Deterministic radial confetti explosion vectors (36 particles covering full 360°)
const CONFETTI_PARTICLES = Array.from({ length: 36 }, (_, idx) => {
  const angle = (idx / 36) * Math.PI * 2 + (idx % 3) * 0.09;
  const dist = 120 + (idx % 5) * 44;
  const dx = Math.round(Math.cos(angle) * dist);
  const dy = Math.round(Math.sin(angle) * dist - 18);
  const rot = ((idx * 73) % 540) - 270;
  const delayMs = (idx % 6) * 22;
  const isEmoji = idx % 6 === 0;
  const width = idx % 2 === 0 ? 10 : 7;
  const height = idx % 3 === 0 ? 14 : 7;
  return {
    id: idx,
    dx,
    dy,
    rot,
    delayMs,
    isEmoji,
    width,
    height,
    color: CONFETTI_COLORS[idx % CONFETTI_COLORS.length]
  };
});

/**
 * 1.25-second full-screen celebration burst triggered when artwork is published:
 *  - Official SPRAY.LAND logo zooming out from the center of the screen toward the viewer
 *  - Simultaneous radial 🎊 confetti explosion
 *  - Strictly non-blocking (`pointer-events: none`) and auto-unmounts at 1250ms.
 */
export default function PublishCelebrationBurst({
  triggerKey = '',
  durationMs = PUBLISH_CELEBRATION_DURATION_MS,
  onComplete = null
}) {
  const [visible, setVisible] = useState(Boolean(triggerKey));

  useEffect(() => {
    if (!triggerKey) {
      setVisible(false);
      return undefined;
    }
    setVisible(true);
    const safeDuration = Math.max(200, Number(durationMs) || PUBLISH_CELEBRATION_DURATION_MS);
    const timer = setTimeout(() => {
      setVisible(false);
      onComplete?.();
    }, safeDuration);
    return () => clearTimeout(timer);
  }, [triggerKey, durationMs, onComplete]);

  if (!visible || !triggerKey) return null;

  const safeDuration = Math.max(200, Number(durationMs) || PUBLISH_CELEBRATION_DURATION_MS);
  const node = (
    <div
      className="publish-celebration-burst"
      data-testid="publish-celebration-burst"
      data-duration-ms={String(safeDuration)}
      style={{ '--celebration-duration': `${safeDuration}ms` }}
      aria-hidden="true"
    >
      <div className="publish-celebration-ring" />
      <div className="publish-celebration-confetti-layer">
        {CONFETTI_PARTICLES.map((p) => (
          <span
            key={p.id}
            className={`publish-confetti-piece ${p.isEmoji ? 'is-emoji' : ''}`}
            style={{
              '--dx': `${p.dx}px`,
              '--dy': `${p.dy}px`,
              '--rot': `${p.rot}deg`,
              '--delay': `${p.delayMs}ms`,
              width: p.isEmoji ? 'auto' : `${p.width}px`,
              height: p.isEmoji ? 'auto' : `${p.height}px`,
              background: p.isEmoji ? 'transparent' : p.color
            }}
          >
            {p.isEmoji ? '🎊' : null}
          </span>
        ))}
      </div>
      <div className="publish-celebration-logo-stage">
        <div className="publish-celebration-logo-zoom">
          <BrandLogo variant="stacked" tone="dark" height={116} decorative />
          <div className="publish-celebration-congrats-tag">🎊 Congrats!</div>
        </div>
      </div>
    </div>
  );

  const portalRoot = getOverlayPortalRoot();
  if (portalRoot) {
    return createPortal(node, portalRoot);
  }
  return node;
}
