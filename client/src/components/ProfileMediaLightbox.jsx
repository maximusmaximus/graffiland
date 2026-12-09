import React, { useEffect } from 'react';
import { createPortal } from 'react-dom';
import BrandLogo from './BrandLogo.jsx';
import XeroIcon from './XeroIcon.jsx';

/**
 * Viewport-fitted lightbox for inspecting a creator's profile icon (avatar) or header banner
 * at full scale. Clicking anywhere outside the enlarged media (or pressing Escape / close)
 * dismisses only this overlay without closing the underlying ProfileModal.
 */
export default function ProfileMediaLightbox({ media, onClose }) {
  useEffect(() => {
    if (!media || typeof window === 'undefined') return undefined;
    const handleKeyDown = (event) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        onClose?.();
      }
    };
    window.addEventListener('keydown', handleKeyDown, true);
    return () => window.removeEventListener('keydown', handleKeyDown, true);
  }, [media, onClose]);

  if (!media) return null;

  const isHeader = media.kind === 'header';
  const kindLabel = isHeader ? 'Profile Banner' : 'Profile Image';
  const handlePrefix = media.handleLabel ? `${media.handleLabel} · ` : '';
  const altText = media.imageUrl
    ? `${handlePrefix}${kindLabel}`
    : isHeader && media.preset?.label
      ? `${handlePrefix}${kindLabel} (${media.preset.label})`
      : `${handlePrefix}Default ${kindLabel}`;

  const overlay = (
    <div
      className={`profile-media-lightbox-backdrop ${isHeader ? 'is-header' : 'is-avatar'}`}
      role="dialog"
      aria-modal="true"
      aria-label={altText}
      data-testid="profile-media-lightbox"
      data-media-kind={media.kind}
      onClick={(e) => {
        e.stopPropagation();
        onClose?.();
      }}
    >
      <button
        type="button"
        className="profile-media-lightbox-close"
        data-testid="profile-media-lightbox-close"
        aria-label={`Close ${kindLabel.toLowerCase()}`}
        title="Close (Esc)"
        onClick={(e) => {
          e.stopPropagation();
          onClose?.();
        }}
      >
        <XeroIcon emoji="❌" size={14} />
      </button>

      <div className="profile-media-lightbox-frame">
        {media.imageUrl ? (
          <img
            src={media.imageUrl}
            alt={altText}
            className={`profile-media-lightbox-img ${isHeader ? 'is-header' : 'is-avatar'}`}
            data-testid="profile-media-lightbox-img"
            onClick={(e) => e.stopPropagation()}
          />
        ) : isHeader ? (
          <div
            className="profile-media-lightbox-preset"
            data-testid="profile-media-lightbox-preset"
            style={media.preset?.background ? { background: media.preset.background } : undefined}
            role="img"
            aria-label={altText}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="profile-banner-grid-overlay" aria-hidden="true" />
            {media.preset?.label && (
              <span className="profile-media-lightbox-preset-badge mono">{media.preset.label}</span>
            )}
          </div>
        ) : (
          <div
            className="profile-media-lightbox-emblem"
            data-testid="profile-media-lightbox-emblem"
            role="img"
            aria-label={altText}
            onClick={(e) => e.stopPropagation()}
          >
            <BrandLogo variant="mark" size={140} decorative />
            {media.monogram && (
              <span className="profile-media-lightbox-monogram">{media.monogram}</span>
            )}
          </div>
        )}
        <div className="profile-media-lightbox-caption" aria-hidden="true">
          <span>
            {handlePrefix}
            {kindLabel}
          </span>
          <span className="profile-media-lightbox-hint">Click outside to close</span>
        </div>
      </div>
    </div>
  );

  if (typeof document !== 'undefined' && document.body) {
    return createPortal(overlay, document.body);
  }
  return overlay;
}
