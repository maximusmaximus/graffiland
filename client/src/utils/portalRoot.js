/**
 * Resolves the DOM container for fixed-position React portals.
 *
 * Inside Android Chrome WebXR `immersive-ar` (`domOverlay: { root: #root }`), Chromium
 * ONLY composites descendants of `#root:xr-overlay` — anything portaled directly onto
 * `document.body` is completely invisible during an AR session.
 *
 * Returning `#root` when present keeps Celebration Bursts, QR Popups, Instagram Story
 * Previews, and Notification popovers 100% visible BOTH inside WebXR and on normal pages.
 */
export function getOverlayPortalRoot(
  doc = typeof document !== 'undefined' ? document : null
) {
  if (!doc) return null;
  return doc.getElementById?.('root') || doc.body || null;
}
