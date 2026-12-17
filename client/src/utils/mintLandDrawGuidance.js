export const FIRST_LAND_DRAW_TIP_STORAGE_KEY = 'sprayland_first_land_draw_tip_seen_v1';

/**
 * Safely checks whether the user has already seen/completed the first-time Mint Land
 * mouse drawing target prompt.
 * @param {Storage | null | undefined} [storage]
 * @returns {boolean}
 */
export function hasSeenFirstLandDrawTip(storage = undefined) {
  const store =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined'
        ? globalThis.localStorage
        : null;
  if (!store || typeof store.getItem !== 'function') return false;
  try {
    return store.getItem(FIRST_LAND_DRAW_TIP_STORAGE_KEY) === '1';
  } catch {
    return false;
  }
}

/**
 * Persists that the user has seen/completed the first-time Mint Land mouse target prompt.
 * @param {Storage | null | undefined} [storage]
 * @returns {boolean}
 */
export function markFirstLandDrawTipSeen(storage = undefined) {
  const store =
    storage !== undefined
      ? storage
      : typeof globalThis !== 'undefined'
        ? globalThis.localStorage
        : null;
  if (!store || typeof store.setItem !== 'function') return false;
  try {
    store.setItem(FIRST_LAND_DRAW_TIP_STORAGE_KEY, '1');
    return true;
  } catch {
    return false;
  }
}

/**
 * Determines whether to show the first-time "draw your first land" guidance prompt
 * when the user first sees the bold target mouse drawing item on the map.
 */
export function shouldShowFirstLandDrawPrompt({
  hasSeenTip = false,
  isDrawModeActive = false,
  hasMouseHoverPreview = false,
  existingDraftCount = 0
} = {}) {
  return Boolean(
    !hasSeenTip &&
      isDrawModeActive &&
      hasMouseHoverPreview &&
      Number(existingDraftCount || 0) === 0
  );
}

/**
 * Returns the floating canvas label above the target mouse drawing prism.
 */
export function getMouseDrawHoverLabel({ showFirstLandPrompt = false } = {}) {
  return showFirstLandPrompt
    ? '🎯 Draw your first land — click or drag!'
    : '🎯 Click or drag to draw land';
}

/**
 * Renders a bold target-outlined footprint border, corner target brackets, and a
 * center bull's-eye crosshair reticle on the 2D overlay canvas for the mouse land
 * drawing preview prism.
 */
export function drawTargetHoverPrismOverlay(
  ctx,
  geom,
  {
    outerColor = '#00f5d4',
    accentColor = '#ffd166',
    showTargetReticle = true
  } = {}
) {
  if (!ctx || !geom || !Array.isArray(geom.bottom) || geom.bottom.length < 4) return;
  const bottom = geom.bottom;

  // 1) Bold dark contrast halo + crisp double outer target border on the base footprint
  ctx.save();
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  ctx.beginPath();
  ctx.moveTo(bottom[0].x, bottom[0].y);
  for (let i = 1; i < 4; i += 1) ctx.lineTo(bottom[i].x, bottom[i].y);
  ctx.closePath();

  ctx.strokeStyle = 'rgba(4, 10, 20, 0.92)';
  ctx.lineWidth = 6.5;
  ctx.shadowBlur = 0;
  ctx.stroke();

  ctx.strokeStyle = outerColor;
  ctx.lineWidth = 3.2;
  ctx.shadowColor = outerColor;
  ctx.shadowBlur = 16;
  ctx.stroke();

  // 2) Bold corner target brackets extending slightly outside each base corner
  const cx = (bottom[0].x + bottom[1].x + bottom[2].x + bottom[3].x) / 4;
  const cy = (bottom[0].y + bottom[1].y + bottom[2].y + bottom[3].y) / 4;
  ctx.shadowBlur = 10;
  for (let i = 0; i < 4; i += 1) {
    const corner = bottom[i];
    const prev = bottom[(i + 3) % 4];
    const next = bottom[(i + 1) % 4];
    const dxOut = corner.x - cx;
    const dyOut = corner.y - cy;
    const lenOut = Math.hypot(dxOut, dyOut) || 1;
    const ox = corner.x + (dxOut / lenOut) * 6;
    const oy = corner.y + (dyOut / lenOut) * 6;

    const toPrevX = prev.x - corner.x;
    const toPrevY = prev.y - corner.y;
    const lenPrev = Math.hypot(toPrevX, toPrevY) || 1;
    const armPrev = Math.min(14, Math.max(7, lenPrev * 0.24));

    const toNextX = next.x - corner.x;
    const toNextY = next.y - corner.y;
    const lenNext = Math.hypot(toNextX, toNextY) || 1;
    const armNext = Math.min(14, Math.max(7, lenNext * 0.24));

    ctx.beginPath();
    ctx.moveTo(ox + (toPrevX / lenPrev) * armPrev, oy + (toPrevY / lenPrev) * armPrev);
    ctx.lineTo(ox, oy);
    ctx.lineTo(ox + (toNextX / lenNext) * armNext, oy + (toNextY / lenNext) * armNext);
    ctx.strokeStyle = 'rgba(4, 10, 20, 0.9)';
    ctx.lineWidth = 5;
    ctx.stroke();
    ctx.strokeStyle = accentColor;
    ctx.lineWidth = 2.6;
    ctx.stroke();
  }

  // 3) High-contrast bull's-eye target reticle at the center of the mouse footprint
  if (showTargetReticle && Number.isFinite(cx) && Number.isFinite(cy)) {
    const outerR = 14;
    const innerR = 4.5;
    const tickIn = 9;
    const tickOut = 20;

    // Dark contrast backing for target ring & ticks
    ctx.shadowBlur = 0;
    ctx.strokeStyle = 'rgba(4, 10, 20, 0.92)';
    ctx.lineWidth = 5.4;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - tickOut, cy);
    ctx.lineTo(cx - tickIn, cy);
    ctx.moveTo(cx + tickIn, cy);
    ctx.lineTo(cx + tickOut, cy);
    ctx.moveTo(cx, cy - tickOut);
    ctx.lineTo(cx, cy - tickIn);
    ctx.moveTo(cx, cy + tickIn);
    ctx.lineTo(cx, cy + tickOut);
    ctx.stroke();

    // Glowing cyan target ring + cardinal crosshair ticks
    ctx.strokeStyle = outerColor;
    ctx.shadowColor = outerColor;
    ctx.shadowBlur = 14;
    ctx.lineWidth = 2.6;
    ctx.beginPath();
    ctx.arc(cx, cy, outerR, 0, Math.PI * 2);
    ctx.stroke();

    ctx.beginPath();
    ctx.moveTo(cx - tickOut, cy);
    ctx.lineTo(cx - tickIn, cy);
    ctx.moveTo(cx + tickIn, cy);
    ctx.lineTo(cx + tickOut, cy);
    ctx.moveTo(cx, cy - tickOut);
    ctx.lineTo(cx, cy - tickIn);
    ctx.moveTo(cx, cy + tickIn);
    ctx.lineTo(cx, cy + tickOut);
    ctx.stroke();

    // Crisp gold + white bull's-eye center pip
    ctx.shadowColor = accentColor;
    ctx.shadowBlur = 10;
    ctx.fillStyle = accentColor;
    ctx.beginPath();
    ctx.arc(cx, cy, innerR, 0, Math.PI * 2);
    ctx.fill();

    ctx.shadowBlur = 0;
    ctx.fillStyle = '#ffffff';
    ctx.beginPath();
    ctx.arc(cx, cy, 2, 0, Math.PI * 2);
    ctx.fill();
  }
  ctx.restore();
}
