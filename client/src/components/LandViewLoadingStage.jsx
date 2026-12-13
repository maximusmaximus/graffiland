import React, { useEffect, useState } from 'react';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';

const FUN_QUIPS_BY_CONTEXT = {
  'your-lands': [
    'Shaking the cans & pulling up your turf',
    'Polishing your 3D parcels & deeds',
    'Warming up the neon paint',
    'Setting up your land studio'
  ],
  'land-view': [
    'Shaking the cans & setting the scene',
    'Mapping every 3D block on this turf',
    'Dialing in the neon glow',
    'Dropping you into 3D space'
  ],
  'map-init': [
    'Spinning up the 3D skyline',
    'Lining up the street grid',
    'Shaking up fresh spray paint',
    'Locking in the isometric angle'
  ],
  'land-models': [
    'Dropping 3D art onto the turf',
    'Adding fresh neon highlights',
    'Snapping every voxel into place',
    'Almost ready to explore'
  ],
  'nearby-lands': [
    'Scanning the block for 3D art',
    'Tuning the street-art radar',
    'Spotting nearby lands & pieces'
  ],
  archive: [
    'Opening the SPRAY.LAND vault',
    'Dusting off archived parcels',
    'Fetching historical 3D deeds'
  ]
};

const PLAYFUL_SPARKS = [
  { id: 'sp-1', angle: '-42deg', dist: '56px', color: '#00f5d4', size: 8, shape: 'cube', delay: '0s' },
  { id: 'sp-2', angle: '18deg', dist: '60px', color: '#ff3e9d', size: 7, shape: 'dot', delay: '0.28s' },
  { id: 'sp-3', angle: '74deg', dist: '54px', color: '#ffd166', size: 8, shape: 'star', delay: '0.56s' },
  { id: 'sp-4', angle: '138deg', dist: '58px', color: '#00bbf9', size: 7, shape: 'cube', delay: '0.84s' },
  { id: 'sp-5', angle: '202deg', dist: '55px', color: '#80ff72', size: 6, shape: 'dot', delay: '1.12s' },
  { id: 'sp-6', angle: '264deg', dist: '57px', color: '#ff6bd6', size: 7, shape: 'star', delay: '1.4s' }
];

/**
 * Unified, big, playful SPRAY.LAND waiting spinner for Land Views ("Your Lands",
 * PlotVisitView, 3D Land Maps, Land Previews, Nearby Lands, and Archive).
 *
 * Keeps all standard `.land-models-loading-*` structure so desktop/mobile orbital rings,
 * sweeping paint-bar progress, reduced-motion overrides, and existing E2E hooks stay aligned,
 * while upgrading presence with hero scaling, dual sonar ripples, floating neon paint sparks,
 * and rotating street-art status quips.
 */
export default function LandViewLoadingStage({
  title = 'Loading your land',
  subtitle = '',
  context = 'land-view',
  variant = 'hero', // 'hero' | 'overlay' | 'compact'
  spraySize = 56,
  className = '',
  testId = 'land-view-loading-stage',
  loaderTestId = 'land-models-spray-loader',
  metaTestId = 'land-models-loading-meta',
  ariaLabel = '',
  loadingCount = undefined
}) {
  const quips = FUN_QUIPS_BY_CONTEXT[context] || FUN_QUIPS_BY_CONTEXT['land-view'];
  const [quipIdx, setQuipIdx] = useState(0);

  useEffect(() => {
    setQuipIdx(0);
    if (subtitle || quips.length <= 1 || typeof window === 'undefined') return undefined;
    const id = window.setInterval(() => {
      setQuipIdx((prev) => (prev + 1) % quips.length);
    }, 2200);
    return () => window.clearInterval(id);
  }, [context, subtitle, quips.length]);

  const activeSubtitle = subtitle || quips[quipIdx % quips.length] || '';
  const isOverlay = variant === 'overlay';
  const rootClass = [
    isOverlay ? 'land-models-loading-center' : 'land-models-loading-card',
    'land-view-loader-stage',
    `is-variant-${variant}`,
    className
  ]
    .filter(Boolean)
    .join(' ');

  return (
    <div
      className={rootClass}
      data-testid={testId}
      data-loader-variant={variant}
      data-loader-context={context}
      data-loading-count={loadingCount !== undefined ? String(loadingCount) : undefined}
      role="status"
      aria-live="polite"
      aria-label={ariaLabel || title}
    >
      <div className="land-view-loader-aura" aria-hidden="true" />

      <div className="land-models-loading-orbit land-view-loader-orbit" aria-hidden="true">
        <span className="land-models-loading-pulse" />
        <span className="land-models-loading-pulse is-echo" />
        <div className="land-view-loader-sparks" data-testid="land-view-loader-sparks">
          {PLAYFUL_SPARKS.map((sp) => (
            <span
              key={sp.id}
              className={`land-view-loader-spark is-${sp.shape}`}
              style={{
                '--spark-angle': sp.angle,
                '--spark-dist': sp.dist,
                '--spark-color': sp.color,
                '--spark-size': `${sp.size}px`,
                '--spark-delay': sp.delay
              }}
            />
          ))}
        </div>
        <SprayCanPendingLoader size={spraySize} testId={loaderTestId} />
      </div>

      <div
        className="land-models-loading-meta is-always-visible land-view-loader-meta"
        data-testid={metaTestId}
      >
        <span className="land-models-loading-text land-view-loader-title">
          {title}
          <span className="land-models-loading-dots" aria-hidden="true">
            <span />
            <span />
            <span />
          </span>
        </span>
        {activeSubtitle && (
          <span
            key={activeSubtitle}
            className="land-view-loader-quip"
            data-testid="land-view-loader-quip"
          >
            {activeSubtitle}
          </span>
        )}
        <span className="land-models-loading-bar land-view-loader-bar" aria-hidden="true" />
      </div>
    </div>
  );
}
