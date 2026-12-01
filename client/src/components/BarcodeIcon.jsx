import React from 'react';

export const BARCODE_BARS = [
  { x: 2, w: 2 },
  { x: 5.5, w: 1.2 },
  { x: 8, w: 2.4 },
  { x: 11.8, w: 1.3 },
  { x: 14.5, w: 1.8 },
  { x: 17.6, w: 1.1 },
  { x: 20, w: 2 }
];

/**
 * Raw SVG HTML string for imperative DOM map markers (MapView 2D / MapView3D).
 * @param {number} [size=15]
 * @returns {string}
 */
export function buildBarcodeIconSvgHtml(size = 15) {
  const rects = BARCODE_BARS.map(
    (b) => `<rect x="${b.x}" y="3" width="${b.w}" height="14" rx="0.5" fill="currentColor" />`
  ).join('');
  return `<svg viewBox="0 0 24 20" width="${size}" height="${Math.round(
    (size * 20) / 24
  )}" fill="none" aria-hidden="true" class="barcode-svg-icon">${rects}</svg>`;
}

/**
 * Crisp barcode icon glyph for land labels to open the mobile directions QR popup.
 */
export default function BarcodeIcon({ size = 16, className = '' }) {
  return (
    <svg
      viewBox="0 0 24 20"
      width={size}
      height={Math.round((size * 20) / 24)}
      fill="none"
      aria-hidden="true"
      className={`barcode-svg-icon ${className}`.trim()}
    >
      {BARCODE_BARS.map((b, idx) => (
        <rect key={idx} x={b.x} y="3" width={b.w} height="14" rx="0.5" fill="currentColor" />
      ))}
    </svg>
  );
}
