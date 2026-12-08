import React, { useEffect, useRef, useState } from 'react';
import BrandLogo from './BrandLogo.jsx';

const SPRAY_SPARKS = [
  { id: 's1', dx: '-118px', dy: '-72px', size: 11, color: '#00f5d4', delay: '260ms', rot: '-22deg' },
  { id: 's2', dx: '124px', dy: '-64px', size: 10, color: '#ff3e7f', delay: '295ms', rot: '28deg' },
  { id: 's3', dx: '-136px', dy: '14px', size: 8, color: '#ffd166', delay: '320ms', rot: '45deg' },
  { id: 's4', dx: '142px', dy: '20px', size: 9, color: '#00bbf9', delay: '305ms', rot: '-35deg' },
  { id: 's5', dx: '-86px', dy: '78px', size: 10, color: '#80ff72', delay: '345ms', rot: '18deg' },
  { id: 's6', dx: '92px', dy: '74px', size: 8, color: '#f15bb5', delay: '330ms', rot: '-40deg' },
  { id: 's7', dx: '-34px', dy: '-104px', size: 7, color: '#ffd166', delay: '280ms', rot: '30deg' },
  { id: 's8', dx: '42px', dy: '96px', size: 7, color: '#00f5d4', delay: '360ms', rot: '-18deg' }
];

function resolveDurationMs(value, fallback, min = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, num);
}

/**
 * Full-screen kinetic launch intro for SPRAY.LAND:
 *  1) 'intro'     (0 -> 780ms, < 1s): Logo (Voxel Spray Can mark + crisp shadowed SPRAY.LAND wordmark)
 *                 zooms inward from outside the viewport into lockup position with subtle neon sparks.
 *  2) 'settle'    (200ms, holding while appReady=false): Crisp wordmark (sharp few-pixel drop shadow)
 *                 holds cleanly over the recessed spray can mark.
 *  3) 'can-focus' (540ms): Wordmark text exits completely while the spray can moves forward from its
 *                 recessed position into the center of the screen, sharp and high contrast.
 *  4) 'fadeout'   (580ms): Centered sharp spray can and dark backdrop smoothly fade out to reveal the live app.
 *  5) 'done'      : Unmounts completely with zero residual DOM nodes.
 */
export default function LaunchSplashOverlay({
  appReady = true,
  introDurationMs = 780,
  settleHoldMs = 200,
  canFocusDurationMs = 540,
  fadeOutDurationMs = 580,
  onComplete = null
}) {
  const [phase, setPhase] = useState('intro'); // 'intro' | 'settle' | 'can-focus' | 'fadeout' | 'done'
  const [introFinished, setIntroFinished] = useState(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const safeIntroMs = resolveDurationMs(introDurationMs, 780, 0);
  const safeSettleMs = resolveDurationMs(settleHoldMs, 200, 0);
  const safeCanFocusMs = resolveDurationMs(canFocusDurationMs, 540, 0);
  const safeFadeOutMs = resolveDurationMs(fadeOutDurationMs, 580, 50);

  // Step 1: Complete the sub-second zoom-in from outside the viewport
  useEffect(() => {
    const t = window.setTimeout(() => {
      setIntroFinished(true);
      setPhase((prev) => (prev === 'intro' ? 'settle' : prev));
    }, safeIntroMs);
    return () => window.clearTimeout(t);
  }, [safeIntroMs]);

  // Step 2: Once intro beat finished AND app is ready, hold briefly then bring the spray can forward without text
  useEffect(() => {
    if (!introFinished || !appReady || phase !== 'settle') return undefined;
    const t = window.setTimeout(() => {
      setPhase('can-focus');
    }, safeSettleMs);
    return () => window.clearTimeout(t);
  }, [introFinished, appReady, phase, safeSettleMs]);

  // Step 3: Hold the sharp, high-contrast centered spray can beat, then begin fading out
  useEffect(() => {
    if (phase !== 'can-focus') return undefined;
    const t = window.setTimeout(() => {
      setPhase('fadeout');
    }, safeCanFocusMs);
    return () => window.clearTimeout(t);
  }, [phase, safeCanFocusMs]);

  // Step 4: Unmount cleanly right after the fadeout completes
  useEffect(() => {
    if (phase !== 'fadeout') return undefined;
    const t = window.setTimeout(() => {
      setPhase('done');
      onCompleteRef.current?.();
    }, safeFadeOutMs);
    return () => window.clearTimeout(t);
  }, [phase, safeFadeOutMs]);

  if (phase === 'done') return null;

  const isCanFocused = phase === 'can-focus' || phase === 'fadeout';
  const isWordmarkVisible = !isCanFocused;

  return (
    <div
      className={`launch-splash-overlay is-phase-${phase}${isCanFocused ? ' is-can-focused' : ''}`}
      data-testid="launch-splash-overlay"
      data-phase={phase}
      role="presentation"
      aria-hidden="true"
      style={{
        '--launch-intro-ms': `${safeIntroMs}ms`,
        '--launch-can-focus-ms': `${safeCanFocusMs}ms`,
        '--launch-fadeout-ms': `${safeFadeOutMs}ms`
      }}
    >
      <div className="launch-splash-aura" />

      <div className="launch-splash-stage">
        {/* Playful neon voxel spray-mist droplets that burst gently as the logo locks into place */}
        <div className="launch-splash-sparks" data-testid="launch-splash-sparks">
          {SPRAY_SPARKS.map((sp) => (
            <span
              key={sp.id}
              className="launch-splash-spark"
              style={{
                '--spark-dx': sp.dx,
                '--spark-dy': sp.dy,
                '--spark-size': `${sp.size}px`,
                '--spark-color': sp.color,
                '--spark-delay': sp.delay,
                '--spark-rot': sp.rot
              }}
            />
          ))}
        </div>

        {/* Voxel Spray Can mark: zooms in recessed behind wordmark, then comes forward sharp & high contrast */}
        <div
          className="launch-splash-mark-layer"
          data-testid="launch-splash-mark-layer"
          data-can-focused={isCanFocused ? 'true' : 'false'}
        >
          <BrandLogo
            variant="mark"
            height={280}
            decorative
            className="launch-splash-mark-img"
          />
        </div>

        {/* SPRAY.LAND wordmark with sharp pixel drop shadow: zooms in with lockup, then exits before can focus */}
        <div
          className="launch-splash-wordmark-layer"
          data-testid="launch-splash-wordmark-layer"
          data-wordmark-visible={isWordmarkVisible ? 'true' : 'false'}
        >
          <BrandLogo
            variant="wordmark"
            tone="dark"
            height={56}
            decorative
            className="launch-splash-wordmark-img"
          />
          <span className="launch-splash-wordmark-sheen" />
        </div>
      </div>
    </div>
  );
}
