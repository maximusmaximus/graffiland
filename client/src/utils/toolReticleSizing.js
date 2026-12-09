import { VOXEL_STEP } from '../../../shared/constants.mjs';
import {
  formatBlockSizeLabel,
  getBlockSizePresetsForTool,
  normalizeBlockScale,
  normalizeSpraycanSizes
} from '../../../shared/voxelStroke.mjs';

const DEG2RAD = Math.PI / 180;

/**
 * Active drawing tools (plus future `pen`) share a generous centered 65% viewport-width
 * interaction target so tapping/holding to draw or erase feels effortless without obscuring
 * the left/right HUD rail buttons.
 */
export const DRAW_TOOL_TARGET_VIEWPORT_WIDTH_RATIO = 0.65;
export const DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW = 65;

export const INTERACTIVE_DRAW_TOOLS = Object.freeze([
  'brush',
  'pencil',
  'pen',
  'spraycan',
  'erase',
  'stack'
]);

export function isInteractiveDrawTool(tool) {
  return INTERACTIVE_DRAW_TOOLS.includes(String(tool || '').trim().toLowerCase());
}

/**
 * Computes the centered 65% viewport-width drawing target width in CSS pixels.
 */
export function computeDrawTargetWidthPx(viewportWidthPx = 390) {
  const safeVpW = Math.max(240, Number(viewportWidthPx) || 390);
  return Math.round(safeVpW * DRAW_TOOL_TARGET_VIEWPORT_WIDTH_RATIO);
}

/**
 * Computes the screen-space circle diameter (px) representing the active draw tool
 * and selected block size (up to 10× for Pencil) or Spraycan dual pixel taper sizes.
 *
 * - Pencil (`pencil` / `pen`): 1.0× crisp voxel footprint diameter (monotonic 0.5× → 10×).
 * - Brush (`brush`): 1.28× spray-can nozzle footprint diameter with inner block core.
 * - Spraycan (`spraycan`): calligraphy ribbon circle interpolating between `spraycanStartPx`
 *   and `spraycanEndPx` along `spraycanProgress` (0..1).
 */
export function computeCenterToolReticleMetrics({
  tool = 'brush',
  blockSize = 1,
  spraycanStartPx = 1,
  spraycanEndPx = 6,
  spraycanProgress = 0,
  depthMeters = 1.8,
  vFovDeg = 65,
  viewportHeightPx = 844,
  viewportWidthPx = 390
} = {}) {
  const normalizedTool = String(tool || 'brush').trim().toLowerCase();
  const isSizedTool = isInteractiveDrawTool(normalizedTool);
  const blockScale = normalizeBlockScale(blockSize);
  const presets = getBlockSizePresetsForTool(normalizedTool);
  const matchedPreset = presets.find((p) => Math.abs(p.scale - blockScale) < 0.05);
  const sizePresetLabel = matchedPreset ? matchedPreset.label : formatBlockSizeLabel(blockScale);

  const safeDepth = Math.max(0.45, Math.min(6, Number(depthMeters) || 1.8));
  const safeFov = Math.max(32, Math.min(82, Number(vFovDeg) || 65));
  const safeVpH = Math.max(320, Number(viewportHeightPx) || 844);
  const safeVpW = Math.max(240, Number(viewportWidthPx) || 390);
  const hitWidthPx = computeDrawTargetWidthPx(safeVpW);
  const maxVisualRingPx = Math.max(176, Math.min(248, Math.round(hitWidthPx * 0.9)));

  if (normalizedTool === 'spraycan') {
    const { smallPx, bigPx } = normalizeSpraycanSizes(spraycanStartPx, spraycanEndPx);
    const t = Math.max(0, Math.min(1, Number(spraycanProgress) || 0));
    const currentPx = smallPx + (bigPx - smallPx) * t;
    const startDiameterPx = Math.round(28 + smallPx * 8);
    const endDiameterPx = Math.round(Math.min(maxVisualRingPx, 28 + bigPx * 11));
    const diameterPx = Math.round(startDiameterPx + (endDiameterPx - startDiameterPx) * t);
    const blockDiameterPx = Math.max(14, Math.round(diameterPx * 0.68));
    const hitDiameterPx = Math.max(hitWidthPx, diameterPx + 14);
    return {
      isSizedTool,
      tool: normalizedTool,
      blockScale,
      sizePresetLabel: `${smallPx}→${bigPx}px`,
      spraycanSmallPx: smallPx,
      spraycanBigPx: bigPx,
      spraycanCurrentPx: Number(currentPx.toFixed(1)),
      startDiameterPx,
      endDiameterPx,
      worldBlockMeters: Number((VOXEL_STEP * 0.5 * currentPx).toFixed(4)),
      worldDiameterMeters: Number((VOXEL_STEP * 0.5 * bigPx).toFixed(4)),
      blockDiameterPx,
      diameterPx,
      hitDiameterPx,
      hitWidthPx,
      hitWidthVw: DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW
    };
  }

  const worldBlockMeters = VOXEL_STEP * blockScale;
  const toolFactor = normalizedTool === 'brush' ? 1.28 : 1.0;
  const worldDiameterMeters = worldBlockMeters * toolFactor;

  const visibleWorldHeight = 2 * safeDepth * Math.tan((safeFov * 0.5) * DEG2RAD);
  const rawBlockPx = (worldBlockMeters / Math.max(0.1, visibleWorldHeight)) * safeVpH;

  // Strictly monotonic across S (0.5×) < M (1×) < L (1.5×) < XL (2×) < 3× .. < 10× at every reach
  const minReadableBlockPx =
    blockScale <= 2
      ? 24 + (blockScale - 0.5) * 26
      : 63 + (blockScale - 2) * 18;
  const maxBlockPx =
    blockScale <= 2 ? 140 : Math.min(maxVisualRingPx, 140 + Math.round((blockScale - 2) * 12));
  const blockDiameterPx = Math.round(
    Math.max(22, Math.min(maxBlockPx, blockScale <= 2 ? Math.max(rawBlockPx, minReadableBlockPx) : Math.max(minReadableBlockPx, Math.min(rawBlockPx, maxBlockPx))))
  );
  const diameterPx = Math.round(
    Math.max(24, Math.min(Math.round(maxBlockPx * toolFactor), blockDiameterPx * toolFactor))
  );
  const hitDiameterPx = Math.max(hitWidthPx, diameterPx + 14);

  return {
    isSizedTool,
    tool: normalizedTool,
    blockScale,
    sizePresetLabel,
    worldBlockMeters: Number(worldBlockMeters.toFixed(4)),
    worldDiameterMeters: Number(worldDiameterMeters.toFixed(4)),
    blockDiameterPx,
    diameterPx,
    hitDiameterPx,
    hitWidthPx,
    hitWidthVw: DRAW_TOOL_TARGET_VIEWPORT_WIDTH_VW
  };
}
