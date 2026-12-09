import React from 'react';

/**
 * Crisp aerosol calligraphy spray-can icon used across the AR tool dock and mode rail.
 */
export default function SpraycanIcon({ size = 22, className = '' }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 24 24"
      fill="none"
      stroke="currentColor"
      strokeWidth="1.9"
      strokeLinecap="round"
      strokeLinejoin="round"
      className={className}
      aria-hidden="true"
    >
      <rect x="6" y="10" width="9" height="11" rx="2" fill="rgba(0, 245, 212, 0.16)" />
      <path d="M7.5 10L9 7h3l1.5 3" />
      <rect x="9.3" y="4.2" width="2.4" height="2.8" rx="0.6" />
      <path d="M8.2 14.2c1.6-1 3 1 4.6 0" stroke="#ffd166" />
      <path d="M15 5.2l4.8-2" stroke="#ff5ea8" />
      <path d="M15.4 6.2h5.2" stroke="#00f5d4" />
      <path d="M15 7.2l4.6 2.1" stroke="#ffd166" />
    </svg>
  );
}
