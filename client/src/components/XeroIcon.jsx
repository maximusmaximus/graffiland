import React, { useState } from 'react';
import xeroemoji from 'xeroemoji';

const lookupCache = new Map();

function resolveXeroEmoji(emoji) {
  if (!emoji) return null;
  if (lookupCache.has(emoji)) return lookupCache.get(emoji);
  const res = xeroemoji.get(emoji) || null;
  lookupCache.set(emoji, res);
  return res;
}

/**
 * Bumps key platform icons cleanly one size tier up so buttons, HUD pills,
 * notifications, and map actions stay sharp and immediately readable on mobile.
 */
export function resolvePlatformIconSize(rawSize = 20) {
  const n = Number(rawSize);
  if (!Number.isFinite(n) || n <= 0) return 24;
  if (n <= 18) return Math.round(n + 3);
  if (n <= 36) return Math.round(n + 4);
  return Math.round(n);
}

export default function XeroIcon({
  emoji,
  size = 20,
  label,
  alt = '',
  className = '',
  style = {}
}) {
  const entry = resolveXeroEmoji(emoji);
  const [mode, setMode] = useState('svg');
  const effectiveSize = resolvePlatformIconSize(size);
  const resolvedAlt = alt || label || '';

  if (!entry || mode === 'text') {
    return (
      <span
        className={`xero-icon ${className}`}
        data-icon-base-size={String(size)}
        data-icon-scaled-size={String(effectiveSize)}
        role={label ? 'img' : undefined}
        aria-label={label}
        aria-hidden={label ? undefined : true}
        style={{ fontSize: `${Math.round(effectiveSize * 0.92)}px`, lineHeight: 1, ...style }}
      >
        {emoji}
      </span>
    );
  }

  const src = mode === 'svg' ? entry.svgUrl : entry.pngUrl;

  return (
    <img
      src={src}
      alt={resolvedAlt}
      aria-hidden={label ? undefined : true}
      width={effectiveSize}
      height={effectiveSize}
      data-icon-base-size={String(size)}
      data-icon-scaled-size={String(effectiveSize)}
      loading="lazy"
      decoding="async"
      className={`xero-icon ${className}`}
      style={{ width: effectiveSize, height: effectiveSize, objectFit: 'contain', ...style }}
      onError={() => {
        if (mode === 'svg' && entry.pngUrl) setMode('png');
        else setMode('text');
      }}
    />
  );
}
