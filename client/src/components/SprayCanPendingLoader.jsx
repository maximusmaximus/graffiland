import React, { useId } from 'react';

const SVG_NS = 'http://www.w3.org/2000/svg';
let imperativeUidCounter = 0;

/**
 * Builds the identical brand spray-can pending loader as an imperative DOM element
 * for non-React surfaces such as floating MapLibre HTML markers.
 * Uses pure createElementNS (no innerHTML).
 */
export function createSprayCanLoaderElement({
  size = 14,
  testId = 'spray-can-pending-loader',
  className = ''
} = {}) {
  const px = Math.max(12, Math.round(Number(size) || 14));
  const sizeTier = px >= 28 ? 'stage' : px >= 20 ? 'medium' : 'inline';
  const uid = `imp${++imperativeUidCounter}`;
  const leftGradId = `sprayCanLeft-${uid}`;
  const rightGradId = `sprayCanRight-${uid}`;
  const mistGradId = `sprayCanMist-${uid}`;

  const el = (tag, attrs = {}, children = []) => {
    const node = document.createElementNS(SVG_NS, tag);
    for (const [k, v] of Object.entries(attrs)) {
      if (v !== undefined && v !== null) node.setAttribute(k, String(v));
    }
    for (const ch of children) node.appendChild(ch);
    return node;
  };

  const makeGrad = (id, x1, y1, x2, y2, stops) =>
    el(
      'linearGradient',
      { id, gradientUnits: 'userSpaceOnUse', x1, y1, x2, y2 },
      stops.map(([offset, color, opacity]) =>
        el('stop', { offset, 'stop-color': color, 'stop-opacity': opacity })
      )
    );

  const defs = el('defs', {}, [
    makeGrad(leftGradId, '0', '2.000', '0', '-2.000', [
      ['0.16', '#ff3b9a'],
      ['1', '#14e8ff']
    ]),
    makeGrad(rightGradId, '0', '2.000', '0', '-2.000', [
      ['0.16', '#b52674'],
      ['1', '#09a6bd']
    ]),
    makeGrad(mistGradId, '0.30', '-4.68', '4.95', '-6.15', [
      ['0', '#d9fdff', '0.96'],
      ['0.38', '#00f0ff', '0.62'],
      ['0.72', '#ff4da6', '0.28'],
      ['1', '#00e5ff', '0']
    ])
  ]);

  const makePuff = (cls, part, top, left, right, colors) =>
    el('g', { class: `spray-loader-puff ${cls}`, 'data-spray-part': part }, [
      el('path', { d: top, fill: colors[0] }),
      el('path', { d: left, fill: colors[1] }),
      el('path', { d: right, fill: colors[2] })
    ]);

  const rootG = el('g', { transform: 'translate(360,724.103) scale(116)' }, [
    el('g', { class: 'spray-loader-motion-lines', 'data-spray-part': 'motion-lines' }, [
      el('path', {
        d: 'M-2.22,-2.25 Q-2.66,-0.95 -2.28,0.45',
        fill: 'none',
        stroke: '#00f5d4',
        'stroke-width': '0.24',
        'stroke-linecap': 'round'
      }),
      el('path', {
        d: 'M-2.68,-1.55 Q-3.02,-0.55 -2.72,0.52',
        fill: 'none',
        stroke: '#ff4da6',
        'stroke-width': '0.18',
        'stroke-linecap': 'round'
      })
    ]),
    el('g', { class: 'spray-loader-can' }, [
      el('path', { d: 'M-1.732,1.000 L0.000,2.000 L0.000,-2.000 L-1.732,-3.000Z', fill: `url(#${leftGradId})` }),
      el('path', { d: 'M1.732,1.000 L0.000,2.000 L0.000,-2.000 L1.732,-3.000Z', fill: `url(#${rightGradId})` }),
      el('path', {
        class: 'spray-loader-glint',
        'data-spray-part': 'glint',
        d: 'M-1.48,-2.52 L-0.78,-2.12 L-0.78,1.18 L-1.48,0.78 Z',
        fill: '#ffffff',
        opacity: '0.26'
      }),
      el('path', { d: 'M0.000,-4.000 L1.732,-3.000 L0.000,-2.000 L-1.732,-3.000Z', fill: '#5ff0ff' }),
      el('path', { d: 'M0.000,-5.250 L1.299,-4.500 L0.000,-3.750 L-1.299,-4.500Z', fill: '#7c6be0' }),
      el('path', { d: 'M-1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L-1.299,-4.500Z', fill: '#4c35cc' }),
      el('path', { d: 'M1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L1.299,-4.500Z', fill: '#312287' }),
      el('g', { class: 'spray-loader-nozzle', 'data-spray-part': 'nozzle' }, [
        el('path', { d: 'M0.000,-5.250 L0.433,-5.000 L0.000,-4.750 L-0.433,-5.000Z', fill: '#ffc069' }),
        el('path', { d: 'M-0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L-0.433,-5.000Z', fill: '#ff9500' }),
        el('path', { d: 'M0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L0.433,-5.000Z', fill: '#d97400' })
      ])
    ]),
    el('circle', {
      class: 'spray-loader-spark',
      'data-spray-part': 'spark',
      cx: '0.58',
      cy: '-4.68',
      r: '0.34',
      fill: '#e6ffff'
    }),
    el('path', {
      class: 'spray-loader-mist',
      'data-spray-part': 'mist',
      d: 'M0.36,-4.76 L4.65,-6.42 L4.92,-4.36 L0.44,-4.34 Z',
      fill: `url(#${mistGradId})`
    }),
    makePuff(
      'spray-loader-puff-1',
      'puff-1',
      'M1.039,-5.000 L1.515,-4.725 L1.039,-4.450 L0.563,-4.725Z',
      'M0.563,-4.175 L1.039,-3.900 L1.039,-4.450 L0.563,-4.725Z',
      'M1.515,-4.175 L1.039,-3.900 L1.039,-4.450 L1.515,-4.725Z',
      ['#ccfaff', '#00f0ff', '#00b8d4']
    ),
    makePuff(
      'spray-loader-puff-2',
      'puff-2',
      'M2.320,-5.460 L2.796,-5.185 L2.320,-4.910 L1.844,-5.185Z',
      'M1.844,-4.635 L2.320,-4.360 L2.320,-4.910 L1.844,-5.185Z',
      'M2.796,-4.635 L2.320,-4.360 L2.320,-4.910 L2.796,-5.185Z',
      ['#ccfaff', '#00f0ff', '#00b8d4']
    ),
    makePuff(
      'spray-loader-puff-3',
      'puff-3',
      'M3.620,-5.920 L4.096,-5.645 L3.620,-5.370 L3.144,-5.645Z',
      'M3.144,-5.095 L3.620,-4.820 L3.620,-5.370 L3.144,-5.645Z',
      'M4.096,-5.095 L3.620,-4.820 L3.620,-5.370 L4.096,-5.645Z',
      ['#ccfaff', '#00f0ff', '#00b8d4']
    ),
    makePuff(
      'spray-loader-puff-4',
      'puff-4',
      'M1.88,-4.15 L2.24,-3.94 L1.88,-3.73 L1.52,-3.94Z',
      'M1.52,-3.52 L1.88,-3.31 L1.88,-3.73 L1.52,-3.94Z',
      'M2.24,-3.52 L1.88,-3.31 L1.88,-3.73 L2.24,-3.94Z',
      ['#ffc2e2', '#ff3e9d', '#c92277']
    ),
    makePuff(
      'spray-loader-puff-5',
      'puff-5',
      'M2.85,-6.28 L3.19,-6.08 L2.85,-5.88 L2.51,-6.08Z',
      'M2.51,-5.68 L2.85,-5.48 L2.85,-5.88 L2.51,-6.08Z',
      'M3.19,-5.68 L2.85,-5.48 L2.85,-5.88 L3.19,-6.08Z',
      ['#fff3b0', '#ffd166', '#e0a426']
    )
  ]);

  const svg = el(
    'svg',
    {
      class: 'spray-can-pending-svg',
      viewBox: '15 -70 1070 1090',
      width: px,
      height: px,
      'aria-hidden': 'true',
      focusable: 'false'
    },
    [defs, rootG]
  );

  const wrap = document.createElement('span');
  wrap.className = `spray-can-pending-loader is-tier-${sizeTier} ${className}`.trim();
  if (testId) wrap.dataset.testid = testId;
  wrap.dataset.sprayCanOnly = 'true';
  wrap.dataset.sizeTier = sizeTier;
  wrap.style.setProperty('--spray-px', `${px}px`);
  wrap.setAttribute('aria-hidden', 'true');
  wrap.appendChild(svg);
  return wrap;
}

/**
 * Animated SPRAY.LAND pending indicator built strictly from our brand spray-can mark
 * (can only — no wordmark text), with vigorous shake/recoil motion, kinetic action arcs,
 * nozzle flash spark, sweeping mist cone, and staggered isometric spray puffs.
 */
export default function SprayCanPendingLoader({
  size = 18,
  label = '',
  className = '',
  testId = 'spray-can-pending-loader'
}) {
  const uid = useId().replace(/[^a-zA-Z0-9_-]/g, '');
  const leftGradId = `sprayCanLeft-${uid}`;
  const rightGradId = `sprayCanRight-${uid}`;
  const mistGradId = `sprayCanMist-${uid}`;
  const px = Math.max(12, Math.round(Number(size) || 18));
  const sizeTier = px >= 28 ? 'stage' : px >= 20 ? 'medium' : 'inline';

  return (
    <span
      className={`spray-can-pending-loader is-tier-${sizeTier} ${className}`.trim()}
      data-testid={testId}
      data-spray-can-only="true"
      data-size-tier={sizeTier}
      style={{ '--spray-px': `${px}px` }}
      role={label ? 'status' : undefined}
      aria-live={label ? 'polite' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : 'true'}
    >
      <svg
        className="spray-can-pending-svg"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="15 -70 1070 1090"
        width={px}
        height={px}
        aria-hidden="true"
        focusable="false"
      >
        <defs>
          <linearGradient
            id={leftGradId}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="2.000"
            x2="0"
            y2="-2.000"
          >
            <stop offset="0.16" stopColor="#ff3b9a" />
            <stop offset="1" stopColor="#14e8ff" />
          </linearGradient>
          <linearGradient
            id={rightGradId}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="2.000"
            x2="0"
            y2="-2.000"
          >
            <stop offset="0.16" stopColor="#b52674" />
            <stop offset="1" stopColor="#09a6bd" />
          </linearGradient>
          <linearGradient
            id={mistGradId}
            gradientUnits="userSpaceOnUse"
            x1="0.30"
            y1="-4.68"
            x2="4.95"
            y2="-6.15"
          >
            <stop offset="0" stopColor="#d9fdff" stopOpacity="0.96" />
            <stop offset="0.38" stopColor="#00f0ff" stopOpacity="0.62" />
            <stop offset="0.72" stopColor="#ff4da6" stopOpacity="0.28" />
            <stop offset="1" stopColor="#00e5ff" stopOpacity="0" />
          </linearGradient>
        </defs>

        <g transform="translate(360,724.103) scale(116)">
          {/* Kinetic shake arcs beside the can so active motion reads instantly */}
          <g className="spray-loader-motion-lines" data-spray-part="motion-lines">
            <path
              d="M-2.22,-2.25 Q-2.66,-0.95 -2.28,0.45"
              fill="none"
              stroke="#00f5d4"
              strokeWidth="0.24"
              strokeLinecap="round"
            />
            <path
              d="M-2.68,-1.55 Q-3.02,-0.55 -2.72,0.52"
              fill="none"
              stroke="#ff4da6"
              strokeWidth="0.18"
              strokeLinecap="round"
            />
          </g>

          {/* Brand Spray Can Body + Collar + Nozzle (moves together with energetic recoil/tilt) */}
          <g className="spray-loader-can">
            <path d="M-1.732,1.000 L0.000,2.000 L0.000,-2.000 L-1.732,-3.000Z" fill={`url(#${leftGradId})`} />
            <path d="M1.732,1.000 L0.000,2.000 L0.000,-2.000 L1.732,-3.000Z" fill={`url(#${rightGradId})`} />
            {/* Moving specular highlight glint on left face */}
            <path
              className="spray-loader-glint"
              data-spray-part="glint"
              d="M-1.48,-2.52 L-0.78,-2.12 L-0.78,1.18 L-1.48,0.78 Z"
              fill="#ffffff"
              opacity="0.26"
            />
            <path d="M0.000,-4.000 L1.732,-3.000 L0.000,-2.000 L-1.732,-3.000Z" fill="#5ff0ff" />
            <path d="M0.000,-5.250 L1.299,-4.500 L0.000,-3.750 L-1.299,-4.500Z" fill="#7c6be0" />
            <path d="M-1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L-1.299,-4.500Z" fill="#4c35cc" />
            <path d="M1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L1.299,-4.500Z" fill="#312287" />

            {/* Animated Orange Nozzle */}
            <g className="spray-loader-nozzle" data-spray-part="nozzle">
              <path d="M0.000,-5.250 L0.433,-5.000 L0.000,-4.750 L-0.433,-5.000Z" fill="#ffc069" />
              <path d="M-0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L-0.433,-5.000Z" fill="#ff9500" />
              <path d="M0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L0.433,-5.000Z" fill="#d97400" />
            </g>
          </g>

          {/* Bright Nozzle Flash Spark */}
          <circle
            className="spray-loader-spark"
            data-spray-part="spark"
            cx="0.58"
            cy="-4.68"
            r="0.34"
            fill="#e6ffff"
          />

          {/* Glowing Wide Spray Mist Cone from Nozzle */}
          <path
            className="spray-loader-mist"
            data-spray-part="mist"
            d="M0.36,-4.76 L4.65,-6.42 L4.92,-4.36 L0.44,-4.34 Z"
            fill={`url(#${mistGradId})`}
          />

          {/* 3 Primary Staggered Isometric Cyan Spray Puffs Shooting Out of the Nozzle */}
          <g className="spray-loader-puff spray-loader-puff-1" data-spray-part="puff-1">
            <path d="M1.039,-5.000 L1.515,-4.725 L1.039,-4.450 L0.563,-4.725Z" fill="#ccfaff" />
            <path d="M0.563,-4.175 L1.039,-3.900 L1.039,-4.450 L0.563,-4.725Z" fill="#00f0ff" />
            <path d="M1.515,-4.175 L1.039,-3.900 L1.039,-4.450 L1.515,-4.725Z" fill="#00b8d4" />
          </g>

          <g className="spray-loader-puff spray-loader-puff-2" data-spray-part="puff-2">
            <path d="M2.320,-5.460 L2.796,-5.185 L2.320,-4.910 L1.844,-5.185Z" fill="#ccfaff" />
            <path d="M1.844,-4.635 L2.320,-4.360 L2.320,-4.910 L1.844,-5.185Z" fill="#00f0ff" />
            <path d="M2.796,-4.635 L2.320,-4.360 L2.320,-4.910 L2.796,-5.185Z" fill="#00b8d4" />
          </g>

          <g className="spray-loader-puff spray-loader-puff-3" data-spray-part="puff-3">
            <path d="M3.620,-5.920 L4.096,-5.645 L3.620,-5.370 L3.144,-5.645Z" fill="#ccfaff" />
            <path d="M3.144,-5.095 L3.620,-4.820 L3.620,-5.370 L3.144,-5.645Z" fill="#00f0ff" />
            <path d="M4.096,-5.095 L3.620,-4.820 L3.620,-5.370 L4.096,-5.645Z" fill="#00b8d4" />
          </g>

          {/* 2 Secondary Neon Accent Paint Droplets (pink + gold) for unmistakable fluid motion */}
          <g className="spray-loader-puff spray-loader-puff-4" data-spray-part="puff-4">
            <path d="M1.88,-4.15 L2.24,-3.94 L1.88,-3.73 L1.52,-3.94Z" fill="#ffc2e2" />
            <path d="M1.52,-3.52 L1.88,-3.31 L1.88,-3.73 L1.52,-3.94Z" fill="#ff3e9d" />
            <path d="M2.24,-3.52 L1.88,-3.31 L1.88,-3.73 L2.24,-3.94Z" fill="#c92277" />
          </g>

          <g className="spray-loader-puff spray-loader-puff-5" data-spray-part="puff-5">
            <path d="M2.85,-6.28 L3.19,-6.08 L2.85,-5.88 L2.51,-6.08Z" fill="#fff3b0" />
            <path d="M2.51,-5.68 L2.85,-5.48 L2.85,-5.88 L2.51,-6.08Z" fill="#ffd166" />
            <path d="M3.19,-5.68 L2.85,-5.48 L2.85,-5.88 L3.19,-6.08Z" fill="#e0a426" />
          </g>
        </g>
      </svg>
      {label ? <span className="spray-can-pending-label">{label}</span> : null}
    </span>
  );
}
