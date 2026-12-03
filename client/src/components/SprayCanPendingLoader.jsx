import React, { useId } from 'react';

/**
 * Animated SPRAY.LAND pending indicator built strictly from our brand spray-can mark
 * (can only — no wordmark text), with cyan isometric spray puffs streaming continuously
 * out of the orange nozzle.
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

  return (
    <span
      className={`spray-can-pending-loader ${className}`.trim()}
      data-testid={testId}
      data-spray-can-only="true"
      role={label ? 'status' : undefined}
      aria-live={label ? 'polite' : undefined}
      aria-label={label || undefined}
      aria-hidden={label ? undefined : 'true'}
    >
      <svg
        className="spray-can-pending-svg"
        xmlns="http://www.w3.org/2000/svg"
        viewBox="80 0 900 980"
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
            <stop offset="0.2" stopColor="#f0389b" />
            <stop offset="1" stopColor="#0fdaf9" />
          </linearGradient>
          <linearGradient
            id={rightGradId}
            gradientUnits="userSpaceOnUse"
            x1="0"
            y1="2.000"
            x2="0"
            y2="-2.000"
          >
            <stop offset="0.2" stopColor="#ad2870" />
            <stop offset="1" stopColor="#0b9db3" />
          </linearGradient>
          <linearGradient
            id={mistGradId}
            gradientUnits="userSpaceOnUse"
            x1="0.35"
            y1="-4.65"
            x2="4.15"
            y2="-5.75"
          >
            <stop offset="0" stopColor="#99f5ff" stopOpacity="0.82" />
            <stop offset="0.55" stopColor="#00e5ff" stopOpacity="0.42" />
            <stop offset="1" stopColor="#00e5ff" stopOpacity="0" />
          </linearGradient>
        </defs>

        <g transform="translate(372.317,724.103) scale(117.9487)">
          {/* Brand Spray Can Body + Collar (can only, zero text) */}
          <g className="spray-loader-can">
            <path d="M-1.732,1.000 L0.000,2.000 L0.000,-2.000 L-1.732,-3.000Z" fill={`url(#${leftGradId})`} />
            <path d="M1.732,1.000 L0.000,2.000 L0.000,-2.000 L1.732,-3.000Z" fill={`url(#${rightGradId})`} />
            <path d="M0.000,-4.000 L1.732,-3.000 L0.000,-2.000 L-1.732,-3.000Z" fill="#4be3fa" />
            <path d="M0.000,-5.250 L1.299,-4.500 L0.000,-3.750 L-1.299,-4.500Z" fill="#6d5ec4" />
            <path d="M-1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L-1.299,-4.500Z" fill="#4430b4" />
            <path d="M1.299,-3.000 L0.000,-2.250 L0.000,-3.750 L1.299,-4.500Z" fill="#2e217a" />
          </g>

          {/* Animated Orange Nozzle */}
          <g className="spray-loader-nozzle" data-spray-part="nozzle">
            <path d="M0.000,-5.250 L0.433,-5.000 L0.000,-4.750 L-0.433,-5.000Z" fill="#ffae4c" />
            <path d="M-0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L-0.433,-5.000Z" fill="#ff8c00" />
            <path d="M0.433,-4.500 L0.000,-4.250 L0.000,-4.750 L0.433,-5.000Z" fill="#cc7000" />
          </g>

          {/* Glowing Spray Mist Cone from Nozzle */}
          <path
            className="spray-loader-mist"
            data-spray-part="mist"
            d="M0.34,-4.72 L3.85,-6.05 L4.12,-4.78 L0.42,-4.42 Z"
            fill={`url(#${mistGradId})`}
          />

          {/* 3 Staggered Isometric Cyan Spray Puffs Shooting Out of the Nozzle */}
          <g className="spray-loader-puff spray-loader-puff-1" data-spray-part="puff-1">
            <path d="M1.039,-5.000 L1.472,-4.750 L1.039,-4.500 L0.606,-4.750Z" fill="#99f5ff" />
            <path d="M0.606,-4.250 L1.039,-4.000 L1.039,-4.500 L0.606,-4.750Z" fill="#00e5ff" />
            <path d="M1.472,-4.250 L1.039,-4.000 L1.039,-4.500 L1.472,-4.750Z" fill="#00b3c7" />
          </g>

          <g className="spray-loader-puff spray-loader-puff-2" data-spray-part="puff-2">
            <path d="M2.252,-5.400 L2.685,-5.150 L2.252,-4.900 L1.819,-5.150Z" fill="#99f5ff" />
            <path d="M1.819,-4.650 L2.252,-4.400 L2.252,-4.900 L1.819,-5.150Z" fill="#00e5ff" />
            <path d="M2.685,-4.650 L2.252,-4.400 L2.252,-4.900 L2.685,-5.150Z" fill="#00b3c7" />
          </g>

          <g className="spray-loader-puff spray-loader-puff-3" data-spray-part="puff-3">
            <path d="M3.464,-5.800 L3.897,-5.550 L3.464,-5.300 L3.031,-5.550Z" fill="#99f5ff" />
            <path d="M3.031,-5.050 L3.464,-4.800 L3.464,-5.300 L3.031,-5.550Z" fill="#00e5ff" />
            <path d="M3.897,-5.050 L3.464,-4.800 L3.464,-5.300 L3.897,-5.550Z" fill="#00b3c7" />
          </g>
        </g>
      </svg>
      {label ? <span className="spray-can-pending-label">{label}</span> : null}
    </span>
  );
}
