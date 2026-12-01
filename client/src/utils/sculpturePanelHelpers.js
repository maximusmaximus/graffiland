import { FEET_PER_METER } from './measurementUnits.js';

export const MODEL_VIEW_3D_MAP_THRESHOLD_FT = 25;
export const MODEL_VIEW_3D_MAP_THRESHOLD_METERS = MODEL_VIEW_3D_MAP_THRESHOLD_FT / FEET_PER_METER; // 7.62 m

/**
 * Returns true when an artwork's longest dimension exceeds 25 feet (7.62 m) and valid coordinates exist,
 * signaling that the model view should embed the clean 3D map underneath it for real-world scale context.
 */
export function shouldShowModelView3dMap({ dims = null, hasCoords = false } = {}) {
  if (!hasCoords || !dims) return false;
  const w = Number(dims.w ?? dims.width ?? 0);
  const h = Number(dims.h ?? dims.height ?? 0);
  const d = Number(dims.d ?? dims.depth ?? 0);
  const longestMeters = Math.max(
    Number.isFinite(w) ? w : 0,
    Number.isFinite(h) ? h : 0,
    Number.isFinite(d) ? d : 0
  );
  return longestMeters > MODEL_VIEW_3D_MAP_THRESHOLD_METERS + 1e-6;
}

/**
 * Formats the IRL Chat message counter clearly so visitors always know how many messages live on this land.
 */
export function formatIrlChatMessageCount(count) {
  const n = Math.max(0, Math.floor(Number(count) || 0));
  if (n === 1) return '1 message on this land';
  return `${n} messages on this land`;
}

export const MOBILE_STAGE_FULL_HEIGHT_PX = 232;
export const MOBILE_STAGE_SHRUNK_HEIGHT_PX = 104;
export const MOBILE_STAGE_COLLAPSE_SCROLL_PX = 110;

/**
 * Computes mobile 3D stage height & compact state as the user scrolls up through land/model
 * details & edit panels so they get spacious room to review and edit while keeping a neat
 * live 3D mini-preview visible above.
 *
 * @param {number} scrollTop
 * @param {{ fullHeight?: number, shrunkHeight?: number, collapseDistance?: number }} [options]
 */
export function computeMobileStageCollapse(
  scrollTop = 0,
  {
    fullHeight = MOBILE_STAGE_FULL_HEIGHT_PX,
    shrunkHeight = MOBILE_STAGE_SHRUNK_HEIGHT_PX,
    collapseDistance = MOBILE_STAGE_COLLAPSE_SCROLL_PX
  } = {}
) {
  const st = Math.max(0, Number(scrollTop) || 0);
  const dist = Math.max(1, Number(collapseDistance) || MOBILE_STAGE_COLLAPSE_SCROLL_PX);
  const progress = Math.max(0, Math.min(1, st / dist));
  const heightPx = Math.round(fullHeight - (fullHeight - shrunkHeight) * progress);
  return {
    progress: Number(progress.toFixed(3)),
    heightPx,
    isShrunk: progress >= 0.25
  };
}
