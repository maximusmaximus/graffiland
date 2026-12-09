import React, { useCallback, useEffect, useRef, useState } from 'react';
import BrandLogo from './BrandLogo.jsx';

export const LAUNCH_SPLASH_REPLAY_EVENT = 'sprayland:replay-launch-splash';

/**
 * Dispatches a global event that replays LaunchSplashOverlay from the beginning.
 * Works across both DesktopHub and MobileStudio with zero prop drilling.
 */
export function requestLaunchSplashReplay() {
  if (typeof window === 'undefined' || typeof window.dispatchEvent !== 'function') return false;
  const EventCtor = window.CustomEvent || window.Event;
  if (typeof EventCtor !== 'function') return false;
  window.dispatchEvent(new EventCtor(LAUNCH_SPLASH_REPLAY_EVENT));
  return true;
}

const SPRAY_SPARKS = [
  { id: 's1', dx: '-118px', dy: '-72px', size: 11, color: '#00f5d4', delay: '240ms', rot: '-22deg' },
  { id: 's2', dx: '124px', dy: '-64px', size: 10, color: '#ff3e7f', delay: '275ms', rot: '28deg' },
  { id: 's3', dx: '-136px', dy: '14px', size: 8, color: '#ffd166', delay: '300ms', rot: '45deg' },
  { id: 's4', dx: '142px', dy: '20px', size: 9, color: '#00bbf9', delay: '285ms', rot: '-35deg' },
  { id: 's5', dx: '-86px', dy: '78px', size: 10, color: '#80ff72', delay: '325ms', rot: '18deg' },
  { id: 's6', dx: '92px', dy: '74px', size: 8, color: '#f15bb5', delay: '310ms', rot: '-40deg' },
  { id: 's7', dx: '-34px', dy: '-104px', size: 7, color: '#ffd166', delay: '260ms', rot: '30deg' },
  { id: 's8', dx: '42px', dy: '96px', size: 7, color: '#00f5d4', delay: '340ms', rot: '-18deg' }
];

function resolveDurationMs(value, fallback, min = 0) {
  const num = Number(value);
  if (!Number.isFinite(num)) return fallback;
  return Math.max(min, num);
}

/**
 * Full-screen kinetic launch intro for SPRAY.LAND:
 *  1) 'intro'     (0 -> 740ms, < 1s): Logo (Voxel Spray Can mark + crisp shadowed SPRAY.LAND wordmark)
 *                 zooms inward from outside the viewport into lockup position with subtle neon sparks.
 *  2) 'settle'    (220ms, holding while appReady=false): Crisp wordmark (sharp few-pixel drop shadow)
 *                 holds cleanly over the recessed spray can mark.
 *  3) 'can-focus' (780ms): Wordmark text & skip hint exit completely while the spray can moves forward
 *                 from its recessed position into the center of the screen, sharp and high contrast,
 *                 holding briefly so the emblem reads clearly before exiting.
 *  4) 'fadeout'   (380ms, or 160ms on tap/Esc skip): Centered sharp spray can and dark backdrop smoothly
 *                 fade out to reveal the live app.
 *  5) 'done'      : Unmounts overlay DOM completely (zero residual nodes) while listening for replay events.
 */
export default function LaunchSplashOverlay({
  appReady = true,
  introDurationMs = 740,
  settleHoldMs = 220,
  canFocusDurationMs = 780,
  fadeOutDurationMs = 380,
  skipFadeOutMs = 160,
  skipArmDelayMs = 180,
  allowSkip = true,
  listenForReplay = true,
  onComplete = null
}) {
  const [replayNonce, setReplayNonce] = useState(0);
  const [phase, setPhase] = useState('intro'); // 'intro' | 'settle' | 'can-focus' | 'fadeout' | 'done'
  const [introFinished, setIntroFinished] = useState(false);
  const [canFocusEntered, setCanFocusEntered] = useState(false);
  const [skipped, setSkipped] = useState(false);
  const skipRequestedRef = useRef(false);
  const pointerArmedRef = useRef(false);
  const onCompleteRef = useRef(onComplete);
  onCompleteRef.current = onComplete;

  const safeIntroMs = resolveDurationMs(introDurationMs, 740, 0);
  const safeSettleMs = resolveDurationMs(settleHoldMs, 220, 0);
  const safeCanFocusMs = resolveDurationMs(canFocusDurationMs, 780, 0);
  const safeFadeOutMs = resolveDurationMs(fadeOutDurationMs, 380, 50);
  const safeSkipFadeOutMs = resolveDurationMs(skipFadeOutMs, 160, 40);
  const safeSkipArmDelayMs = resolveDurationMs(skipArmDelayMs, 180, 0);
  const activeFadeOutMs = skipped ? safeSkipFadeOutMs : safeFadeOutMs;
  const isExitingOrDone = phase === 'fadeout' || phase === 'done';

  const triggerSkip = useCallback(() => {
    if (!allowSkip) return;
    if (isExitingOrDone) return;
    if (!appReady) {
      // Queue quick dismissal as soon as boot finishes so users never skip into a blank loading backdrop
      skipRequestedRef.current = true;
      return;
    }
    skipRequestedRef.current = false;
    setSkipped(true);
    setPhase('fadeout');
  }, [allowSkip, appReady, isExitingOrDone]);

  // Listen for external "Replay intro" requests even after phase === 'done'
  useEffect(() => {
    if (!listenForReplay || typeof window === 'undefined') return undefined;
    const handleReplay = () => {
      skipRequestedRef.current = false;
      pointerArmedRef.current = false;
      setSkipped(false);
      setCanFocusEntered(false);
      setIntroFinished(false);
      setPhase('intro');
      setReplayNonce((n) => n + 1);
    };
    window.addEventListener(LAUNCH_SPLASH_REPLAY_EVENT, handleReplay);
    return () => window.removeEventListener(LAUNCH_SPLASH_REPLAY_EVENT, handleReplay);
  }, [listenForReplay]);

  // Flush queued skip right when appReady flips true
  useEffect(() => {
    if (!allowSkip || !appReady || !skipRequestedRef.current) return;
    if (isExitingOrDone) return;
    skipRequestedRef.current = false;
    setSkipped(true);
    setPhase('fadeout');
  }, [allowSkip, appReady, isExitingOrDone]);

  // Arm pointer/tap skip after a brief grace window so a click opening "Replay intro" never immediately skips it
  useEffect(() => {
    if (!allowSkip || isExitingOrDone) {
      pointerArmedRef.current = false;
      return undefined;
    }
    if (safeSkipArmDelayMs === 0) {
      pointerArmedRef.current = true;
      return undefined;
    }
    pointerArmedRef.current = false;
    const t = window.setTimeout(() => {
      pointerArmedRef.current = true;
    }, safeSkipArmDelayMs);
    return () => window.clearTimeout(t);
  }, [allowSkip, replayNonce, safeSkipArmDelayMs, isExitingOrDone]);

  // Non-blocking global tap/pointerdown + Escape skip listeners (overlay stays pointer-events: none)
  useEffect(() => {
    if (!allowSkip || isExitingOrDone) return undefined;
    const onKeyDown = (e) => {
      if (e.key !== 'Escape') return;
      e.preventDefault();
      e.stopPropagation();
      triggerSkip();
    };
    const onPointerDown = (e) => {
      if (!pointerArmedRef.current) return;
      if (typeof e.button === 'number' && e.button !== 0) return;
      triggerSkip();
    };
    window.addEventListener('keydown', onKeyDown, true);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKeyDown, true);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [allowSkip, isExitingOrDone, triggerSkip]);

  // Step 1: Complete the sub-second zoom-in from outside the viewport
  useEffect(() => {
    const t = window.setTimeout(() => {
      setIntroFinished(true);
      setPhase((prev) => (prev === 'intro' ? 'settle' : prev));
    }, safeIntroMs);
    return () => window.clearTimeout(t);
  }, [safeIntroMs, replayNonce]);

  // Step 2: Once intro beat finished AND app is ready, hold briefly then bring the spray can forward without text
  useEffect(() => {
    if (!introFinished || !appReady || phase !== 'settle') return undefined;
    const t = window.setTimeout(() => {
      setCanFocusEntered(true);
      setPhase('can-focus');
    }, safeSettleMs);
    return () => window.clearTimeout(t);
  }, [introFinished, appReady, phase, safeSettleMs, replayNonce]);

  // Step 3: Hold the sharp, high-contrast centered spray can beat, then begin fading out
  useEffect(() => {
    if (phase !== 'can-focus') return undefined;
    const t = window.setTimeout(() => {
      setPhase('fadeout');
    }, safeCanFocusMs);
    return () => window.clearTimeout(t);
  }, [phase, safeCanFocusMs, replayNonce]);

  // Step 4: Unmount cleanly right after the fadeout completes
  useEffect(() => {
    if (phase !== 'fadeout') return undefined;
    const t = window.setTimeout(() => {
      setPhase('done');
      onCompleteRef.current?.();
    }, activeFadeOutMs);
    return () => window.clearTimeout(t);
  }, [phase, activeFadeOutMs, replayNonce]);

  if (phase === 'done') return null;

  // Preserve can-focused state if user skips mid can-focus so the spray can never snaps back while fading out
  const isCanFocused = canFocusEntered;
  const isWordmarkVisible = !isCanFocused;
  const showSkipHint = allowSkip && appReady && !isCanFocused && !isExitingOrDone;

  return (
    <div
      key={replayNonce}
      className={`launch-splash-overlay is-phase-${phase}${isCanFocused ? ' is-can-focused' : ''}${
        skipped ? ' is-skipped' : ''
      }${replayNonce > 0 ? ' is-replay' : ''}`}
      data-testid="launch-splash-overlay"
      data-phase={phase}
      data-skipped={skipped ? 'true' : 'false'}
      data-replay-count={String(replayNonce)}
      role="presentation"
      aria-hidden="true"
      style={{
        '--launch-intro-ms': `${safeIntroMs}ms`,
        '--launch-can-focus-ms': `${safeCanFocusMs}ms`,
        '--launch-fadeout-ms': `${activeFadeOutMs}ms`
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

      {allowSkip && (
        <span
          className={`launch-splash-skip-hint${showSkipHint ? ' is-visible' : ''}`}
          data-testid="launch-splash-skip-hint"
          data-visible={showSkipHint ? 'true' : 'false'}
        >
          Tap or press Esc to skip
        </span>
      )}
    </div>
  );
}
