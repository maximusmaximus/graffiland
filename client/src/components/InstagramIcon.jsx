import React from 'react';

/**
 * Crisp Instagram camera vector logo glyph for the Instagram Story share button.
 */
export default function InstagramIcon({ size = 16, className = '' }) {
  return (
    <svg
      viewBox="0 0 24 24"
      width={size}
      height={size}
      fill="none"
      aria-hidden="true"
      className={`instagram-svg-icon ${className}`.trim()}
    >
      <rect
        x="2.5"
        y="2.5"
        width="19"
        height="19"
        rx="5.5"
        stroke="currentColor"
        strokeWidth="2"
      />
      <circle cx="12" cy="12" r="4.3" stroke="currentColor" strokeWidth="2" />
      <circle cx="17.6" cy="6.4" r="1.25" fill="currentColor" />
    </svg>
  );
}
