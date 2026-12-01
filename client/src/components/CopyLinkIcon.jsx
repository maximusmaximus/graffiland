import React from 'react';

const LINK_PATH_A =
  'M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71';
const LINK_PATH_B =
  'M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71';

/**
 * Raw SVG HTML string for imperative DOM map markers (MapView 2D / MapView3D).
 * Crisp chain-link icon that clearly communicates "Copy Share Link" across light & dark maps.
 * @param {number} [size=18]
 * @returns {string}
 */
export function buildCopyLinkIconSvgHtml(size = 18) {
  const px = Math.max(12, Math.round(Number(size) || 18));
  return `<svg viewBox="0 0 24 24" width="${px}" height="${px}" fill="none" stroke="currentColor" stroke-width="2.35" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" class="copy-link-svg-icon"><path d="${LINK_PATH_A}" /><path d="${LINK_PATH_B}" /></svg>`;
}

/**
 * Crisp chain-link vector icon for Copy Share Link buttons across all 2D, 3D, AR & modal viewports.
 */
export default function CopyLinkIcon({ size = 18, className = '' }) {
  const px = Math.max(12, Math.round(Number(size) || 18));
  return (
    <svg
      viewBox="0 0 24 24"
      width={px}
      height={px}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.35"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      className={`copy-link-svg-icon ${className}`.trim()}
    >
      <path d={LINK_PATH_A} />
      <path d={LINK_PATH_B} />
    </svg>
  );
}
