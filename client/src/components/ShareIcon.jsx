import React from 'react';

/**
 * Returns raw inline SVG markup for imperative DOM map labels (e.g. MapView3D.jsx).
 * Uses the standard 3-node connected share icon with crisp rounded strokes.
 */
export function buildShareIconSvgHtml(size = 16) {
  const s = Number(size) || 16;
  return (
    `<svg viewBox="0 0 24 24" width="${s}" height="${s}" fill="none" ` +
    'stroke="currentColor" stroke-width="2.1" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true" focusable="false" class="share-node-icon">' +
    '<circle cx="18" cy="5" r="2.75" />' +
    '<circle cx="6" cy="12" r="2.75" />' +
    '<circle cx="18" cy="19" r="2.75" />' +
    '<line x1="8.42" y1="13.41" x2="15.59" y2="17.59" />' +
    '<line x1="15.58" y1="6.41" x2="8.42" y2="10.59" />' +
    '</svg>'
  );
}

/**
 * Universal Share icon glyph used across map labels, headers, and panels
 * to open the unified SPRAY.LAND Share Hub.
 */
export default function ShareIcon({ size = 16, className = '' }) {
  const s = Number(size) || 16;
  return (
    <svg
      viewBox="0 0 24 24"
      width={s}
      height={s}
      fill="none"
      stroke="currentColor"
      strokeWidth="2.1"
      strokeLinecap="round"
      strokeLinejoin="round"
      aria-hidden="true"
      focusable="false"
      className={['share-node-icon', className].filter(Boolean).join(' ')}
    >
      <circle cx="18" cy="5" r="2.75" />
      <circle cx="6" cy="12" r="2.75" />
      <circle cx="18" cy="19" r="2.75" />
      <line x1="8.42" y1="13.41" x2="15.59" y2="17.59" />
      <line x1="15.58" y1="6.41" x2="8.42" y2="10.59" />
    </svg>
  );
}
