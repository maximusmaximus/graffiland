import { VOXEL_STEP } from '../../../shared/constants.mjs';
import {
  formatBlockSizeLabel,
  getBlockSizePresetsForTool,
  normalizeBlockScaleForTool,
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
  const blockScale = normalizeBlockScaleForTool(blockSize, normalizedTool);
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

/**
 * Selector matching visible HUD chrome widgets that can sit over or collide with
 * the active AR drawing tool's reticle caption pill. Transparent full-row layout
 * wrappers are explicitly excluded so gaps between sibling pills stay usable.
 */
export const RETICLE_CAPTION_OBSTACLE_SELECTOR = [
  '.hud-layer .hud-interactive:not(.outside-land-confirm-backdrop):not(.draw-done-center-dock):not(.ar-nearby-land-banner-stack):not(.ar-nearby-land-pill-row):not(.ar-edge-history-stack)',
  '.hud-layer > button',
  '.hud-layer > [role="button"]',
  '.hud-layer > [role="status"]',
  '.hud-layer > [role="alert"]',
  '.hud-layer > [role="region"]',
  '.hud-layer .ar-edge-history-btn',
  '.hud-layer .floating-tools-toggle',
  '.hud-layer .draw-volume-meter.is-visible',
  '.hud-layer .ar-floating-land-label',
  '.hud-layer .toast',
  '.hud-layer .studio-toast',
  '.hud-layer .brush-options-popover',
  '.hud-layer .ar-mode-switch-toggle',
  '.hud-layer .scene-scan-box',
  '.hud-layer .key-carousel',
  '.hud-layer .key-done-publish-btn',
  '.hud-layer .pencil-plane-bar',
  '.draw-side-peek-badge',
  '[role="dialog"]',
  '[role="alertdialog"]'
].join(', ');

function rectOverlapArea(a, b, pad = 0) {
  const ix = Math.max(0, Math.min(a.right, b.right + pad) - Math.max(a.left, b.left - pad));
  if (ix <= 0) return 0;
  const iy = Math.max(0, Math.min(a.bottom, b.bottom + pad) - Math.max(a.top, b.top - pad));
  return ix * iy;
}

function totalObstacleOverlap(rect, obstacles, pad) {
  let area = 0;
  for (let i = 0; i < obstacles.length; i += 1) {
    area += rectOverlapArea(rect, obstacles[i], pad);
  }
  return area;
}

function clamp(val, min, max) {
  if (max < min) return min;
  return Math.max(min, Math.min(max, val));
}

function collectRowSlideCandidates(placementBase, top, w, h, centerX, safeLeft, safeRight, obstacles, obstaclePad, compact) {
  const candidates = [];
  const rowBand = { left: safeLeft, right: safeRight, top, bottom: top + h };
  const rowHits = obstacles.filter((o) => rectOverlapArea(rowBand, o, obstaclePad) > 0);
  const seenLefts = new Set();
  const pushCandidate = (placement, rawLeft, orderBias = 0) => {
    const left = Math.round(clamp(rawLeft, safeLeft, safeRight - w));
    const key = `${left}:${Math.round(top)}:${Math.round(w)}`;
    if (seenLefts.has(key)) return;
    seenLefts.add(key);
    candidates.push({
      placement,
      left,
      top: Math.round(top),
      width: Math.round(w),
      height: Math.round(h),
      maxWidth: compact ? Math.round(w) : null,
      compact,
      orderBias
    });
  };

  for (const obs of rowHits) {
    const leftSlot = obs.left - obstaclePad - w;
    if (leftSlot >= safeLeft - 0.5) {
      pushCandidate(`${placementBase}-left`, leftSlot, Math.abs(leftSlot + w / 2 - centerX) * 0.01);
    }
    const rightSlot = obs.right + obstaclePad;
    if (rightSlot + w <= safeRight + 0.5) {
      pushCandidate(`${placementBase}-right`, rightSlot, Math.abs(rightSlot + w / 2 - centerX) * 0.01 + 0.001);
    }
  }

  pushCandidate(`${placementBase}-left`, safeLeft, 2);
  pushCandidate(`${placementBase}-right`, safeRight - w, 2.001);
  candidates.sort((a, b) => a.orderBias - b.orderBias);
  return candidates;
}

/**
 * Computes the clearest unobstructed position (`left`, `top`, `maxWidth`, `compact`,
 * `placement`, `blocked`) for the floating AR drawing-tool reticle caption pill relative
 * to the studio container coordinates.
 *
 * Placement order keeps the caption directly beneath the tool ring when clear, then shifts
 * above, slides left/right of blocking chrome on the below/above band, moves cleanly to the
 * left or right side of the ring (trying single-line first, then compact 2-line wrapping
 * inside available side lanes), tucks inside the upper/lower arc of oversized rings when
 * clear of the inner brush/block core, and finally selects the lowest-overlap in-bounds slot.
 *
 * @param {{
 *   anchorRect: { left: number, top: number, right: number, bottom: number },
 *   captionSize: { width: number, height: number },
 *   viewportRect: { left: number, top: number, right: number, bottom: number },
 *   obstacles?: Array<{ left: number, top: number, right: number, bottom: number }>,
 *   coreHeightPx?: number,
 *   gap?: number,
 *   obstaclePad?: number,
 *   edgePad?: number
 * }} params
 */
export function computeReticleCaptionPlacement({
  anchorRect,
  captionSize,
  viewportRect,
  obstacles = [],
  coreHeightPx = 28,
  gap = 8,
  obstaclePad = 6,
  edgePad = 10
}) {
  const safeLeft = Math.round((viewportRect?.left ?? 0) + edgePad);
  const safeTop = Math.round((viewportRect?.top ?? 0) + edgePad);
  const safeRight = Math.round(Math.max(safeLeft + 100, (viewportRect?.right ?? 390) - edgePad));
  const safeBottom = Math.round(Math.max(safeTop + 40, (viewportRect?.bottom ?? 844) - edgePad));
  const availW = safeRight - safeLeft;
  const availH = safeBottom - safeTop;

  const rawW = Math.max(40, Math.ceil(Number(captionSize?.width) || 140));
  const rawH = Math.max(18, Math.ceil(Number(captionSize?.height) || 22));
  const singleFitsWidth = rawW <= availW;
  const baseW = Math.min(rawW, availW);
  const baseCompact = !singleFitsWidth;
  const baseH = baseCompact ? Math.min(availH, Math.ceil(rawH * 1.95)) : Math.min(availH, rawH);

  const aLeft = Number(anchorRect?.left ?? safeLeft + availW * 0.5 - 32);
  const aRight = Number(anchorRect?.right ?? safeLeft + availW * 0.5 + 32);
  const aTop = Number(anchorRect?.top ?? safeTop + availH * 0.5 - 32);
  const aBottom = Number(anchorRect?.bottom ?? safeTop + availH * 0.5 + 32);
  const anchorCx = (aLeft + aRight) * 0.5;
  const anchorCy = (aTop + aBottom) * 0.5;
  const anchorH = Math.max(0, aBottom - aTop);

  const validObstacles = (Array.isArray(obstacles) ? obstacles : []).filter(
    (o) =>
      o &&
      Number.isFinite(o.left) &&
      Number.isFinite(o.top) &&
      Number.isFinite(o.right) &&
      Number.isFinite(o.bottom) &&
      o.right > o.left + 1 &&
      o.bottom > o.top + 1
  );

  const isInsideSafe = (c) =>
    c.left >= safeLeft - 0.5 &&
    c.top >= safeTop - 0.5 &&
    c.left + c.width <= safeRight + 0.5 &&
    c.top + c.height <= safeBottom + 0.5;

  const candidates = [];
  const pushIfVerticalFits = (placement, rawLeft, rawTop, w, h, compact = false, orderBias = 0) => {
    const top = Math.round(rawTop);
    if (top < safeTop || top + h > safeBottom) return;
    const left = Math.round(clamp(rawLeft, safeLeft, safeRight - w));
    candidates.push({
      placement,
      left,
      top,
      width: Math.round(w),
      height: Math.round(h),
      maxWidth: compact ? Math.round(w) : null,
      compact,
      orderBias
    });
  };

  const centeredLeft = anchorCx - baseW * 0.5;
  const belowTop = aBottom + gap;
  const aboveTop = aTop - gap - baseH;

  // 1. Preferred centered below, then centered above
  pushIfVerticalFits('below', centeredLeft, belowTop, baseW, baseH, baseCompact, 0);
  pushIfVerticalFits('above', centeredLeft, aboveTop, baseW, baseH, baseCompact, 1);

  // 2. Single-line left and right directly outside the tool ring (keeps label anchored near ring center)
  const sideYs = [
    anchorCy - baseH * 0.5,
    aTop + 6,
    aBottom - baseH - 6
  ];
  const leftLaneW = Math.floor(aLeft - gap - safeLeft);
  const rightLaneW = Math.floor(safeRight - (aRight + gap));
  for (let i = 0; i < sideYs.length; i += 1) {
    const sy = clamp(sideYs[i], safeTop, safeBottom - baseH);
    if (leftLaneW >= baseW) {
      pushIfVerticalFits('left', aLeft - gap - baseW, sy, baseW, baseH, baseCompact, 2 + i * 0.2);
    }
    if (rightLaneW >= baseW) {
      pushIfVerticalFits('right', aRight + gap, sy, baseW, baseH, baseCompact, 2.1 + i * 0.2);
    }
  }

  // 3. Single-line horizontal slide left/right along the below and above bands (around blocking center pills)
  if (belowTop >= safeTop && belowTop + baseH <= safeBottom) {
    candidates.push(
      ...collectRowSlideCandidates('below', belowTop, baseW, baseH, anchorCx, safeLeft, safeRight, validObstacles, obstaclePad, baseCompact)
    );
  }
  if (aboveTop >= safeTop && aboveTop + baseH <= safeBottom) {
    candidates.push(
      ...collectRowSlideCandidates('above', aboveTop, baseW, baseH, anchorCx, safeLeft, safeRight, validObstacles, obstaclePad, baseCompact)
    );
  }

  // 4. Compact 2-line wrapped candidates for narrower left/right lanes beside blocking chrome or beside the ring
  const minCompactW = 104;
  if (!baseCompact && rawW > minCompactW + 12) {
    const compactH = Math.min(availH, Math.ceil(rawH * 1.92));
    const bandTops = [
      { name: 'below', top: aBottom + gap },
      { name: 'above', top: aTop - gap - compactH }
    ];
    for (const band of bandTops) {
      if (band.top < safeTop || band.top + compactH > safeBottom) continue;
      const bandRect = { left: safeLeft, right: safeRight, top: band.top, bottom: band.top + compactH };
      const hits = validObstacles.filter((o) => rectOverlapArea(bandRect, o, obstaclePad) > 0);
      for (const obs of hits) {
        const gapL = Math.floor(obs.left - obstaclePad - safeLeft);
        if (gapL >= minCompactW && gapL < rawW) {
          const cw = Math.min(gapL, Math.ceil(rawW * 0.72));
          pushIfVerticalFits(`${band.name}-left`, obs.left - obstaclePad - cw, band.top, cw, compactH, true, 6);
        }
        const gapR = Math.floor(safeRight - (obs.right + obstaclePad));
        if (gapR >= minCompactW && gapR < rawW) {
          const cw = Math.min(gapR, Math.ceil(rawW * 0.72));
          pushIfVerticalFits(`${band.name}-right`, obs.right + obstaclePad, band.top, cw, compactH, true, 6.1);
        }
      }
    }
    if (leftLaneW >= minCompactW && leftLaneW < rawW) {
      const cw = Math.min(leftLaneW, Math.ceil(rawW * 0.76));
      for (const sy of [anchorCy - compactH * 0.5, aTop + 4, aBottom - compactH - 4]) {
        pushIfVerticalFits('left', aLeft - gap - cw, clamp(sy, safeTop, safeBottom - compactH), cw, compactH, true, 7);
      }
    }
    if (rightLaneW >= minCompactW && rightLaneW < rawW) {
      const cw = Math.min(rightLaneW, Math.ceil(rawW * 0.76));
      for (const sy of [anchorCy - compactH * 0.5, aTop + 4, aBottom - compactH - 4]) {
        pushIfVerticalFits('right', aRight + gap, clamp(sy, safeTop, safeBottom - compactH), cw, compactH, true, 7.1);
      }
    }
  }

  // 5. Tucked strictly inside the upper or lower inner arc of a large ring (clear of inner crosshair/core)
  const safeCoreHalf = Math.max(12, Math.min(anchorH * 0.22, Number(coreHeightPx || 28) * 0.5));
  const innerInset = 12;
  const insideTopY = aTop + innerInset;
  const insideBottomY = aBottom - innerInset - baseH;
  if (anchorH >= safeCoreHalf * 2 + baseH * 2 + innerInset * 2 + 12) {
    if (insideTopY + baseH + 6 <= anchorCy - safeCoreHalf) {
      pushIfVerticalFits('inside-top', centeredLeft, insideTopY, baseW, baseH, baseCompact, 8);
      if (insideTopY >= safeTop && insideTopY + baseH <= safeBottom) {
        candidates.push(
          ...collectRowSlideCandidates('inside-top', insideTopY, baseW, baseH, anchorCx, safeLeft, safeRight, validObstacles, obstaclePad, baseCompact)
        );
      }
    }
    if (insideBottomY - 6 >= anchorCy + safeCoreHalf) {
      pushIfVerticalFits('inside-bottom', centeredLeft, insideBottomY, baseW, baseH, baseCompact, 8.2);
    }
  }

  // Return the highest-priority fully clear candidate first
  for (let i = 0; i < candidates.length; i += 1) {
    const c = candidates[i];
    if (!isInsideSafe(c)) continue;
    const rect = { left: c.left, top: c.top, right: c.left + c.width, bottom: c.top + c.height };
    if (totalObstacleOverlap(rect, validObstacles, obstaclePad) === 0) {
      return {
        placement: c.placement,
        left: c.left,
        top: c.top,
        maxWidth: c.compact ? c.maxWidth : availW,
        compact: c.compact,
        blocked: false
      };
    }
  }

  // 6. Vertical band sweep across safe viewport (left, center, right) to locate any open pocket
  const stepY = Math.max(18, Math.round(baseH + 4));
  const sweepRows = [];
  for (let y = safeTop; y <= safeBottom - baseH; y += stepY) {
    sweepRows.push(y);
  }
  sweepRows.sort((y1, y2) => Math.abs(y1 + baseH * 0.5 - anchorCy) - Math.abs(y2 + baseH * 0.5 - anchorCy));
  const sweepXs = [
    { suffix: '', x: clamp(centeredLeft, safeLeft, safeRight - baseW) },
    { suffix: '-left', x: safeLeft },
    { suffix: '-right', x: safeRight - baseW }
  ];
  for (const y of sweepRows) {
    const baseName = y + baseH * 0.5 <= anchorCy ? 'above' : 'below';
    for (const sx of sweepXs) {
      const left = Math.round(sx.x);
      const top = Math.round(y);
      const rect = { left, top, right: left + baseW, bottom: top + baseH };
      if (totalObstacleOverlap(rect, validObstacles, obstaclePad) === 0) {
        return {
          placement: `${baseName}${sx.suffix}`,
          left,
          top,
          maxWidth: availW,
          compact: baseCompact,
          blocked: false
        };
      }
      candidates.push({
        placement: `${baseName}${sx.suffix}`,
        left,
        top,
        width: baseW,
        height: baseH,
        maxWidth: baseCompact ? baseW : null,
        compact: baseCompact,
        orderBias: 10
      });
    }
  }

  // 7. Guaranteed clamped fallback: pick minimum real obstacle overlap closest to the ring
  const fallbackList =
    candidates.length > 0
      ? candidates
      : [
          {
            placement: 'below',
            left: Math.round(clamp(centeredLeft, safeLeft, safeRight - baseW)),
            top: Math.round(clamp(belowTop, safeTop, safeBottom - baseH)),
            width: baseW,
            height: baseH,
            maxWidth: baseCompact ? baseW : null,
            compact: baseCompact,
            orderBias: 0
          }
        ];

  let best = fallbackList[0];
  let bestOverlap = Infinity;
  let bestDist = Infinity;
  for (const c of fallbackList) {
    const left = Math.round(clamp(c.left, safeLeft, safeRight - c.width));
    const top = Math.round(clamp(c.top, safeTop, safeBottom - c.height));
    const rect = { left, top, right: left + c.width, bottom: top + c.height };
    const overlap = totalObstacleOverlap(rect, validObstacles, 0);
    const dist = Math.hypot(left + c.width * 0.5 - anchorCx, top + c.height * 0.5 - anchorCy) + (c.orderBias || 0) * 10;
    if (overlap < bestOverlap - 1 || (Math.abs(overlap - bestOverlap) <= 1 && dist < bestDist)) {
      best = { ...c, left, top };
      bestOverlap = overlap;
      bestDist = dist;
    }
  }

  return {
    placement: best.placement,
    left: best.left,
    top: best.top,
    maxWidth: best.compact && best.maxWidth ? best.maxWidth : availW,
    compact: Boolean(best.compact),
    blocked: bestOverlap > 0
  };
}

/**
 * Collects bounding rectangles (relative to `hostRect`) for visible HUD overlays inside
 * `containerEl` that should not obscure the center reticle tool caption.
 */
export function collectReticleCaptionObstacles({
  containerEl,
  hostRect,
  excludeEls = []
}) {
  if (!containerEl || !hostRect || typeof containerEl.querySelectorAll !== 'function') {
    return [];
  }
  const win = typeof window !== 'undefined' ? window : null;
  const hostW = Math.max(1, hostRect.width || hostRect.right - hostRect.left);
  const hostH = Math.max(1, hostRect.height || hostRect.bottom - hostRect.top);
  const nodes = containerEl.querySelectorAll(RETICLE_CAPTION_OBSTACLE_SELECTOR);
  const excluded = excludeEls.filter(Boolean);
  const rects = [];

  for (let i = 0; i < nodes.length; i += 1) {
    const el = nodes[i];
    if (!el || typeof el.getBoundingClientRect !== 'function') continue;
    let skip = false;
    for (let j = 0; j < excluded.length; j += 1) {
      const ex = excluded[j];
      if (el === ex || el.contains(ex) || ex.contains(el)) {
        skip = true;
        break;
      }
    }
    if (skip) continue;
    if (typeof el.closest === 'function' && el.closest('.is-camera-hidden, [hidden], [aria-hidden="true"]')) {
      continue;
    }
    if (win && typeof win.getComputedStyle === 'function') {
      try {
        const st = win.getComputedStyle(el);
        if (
          st.display === 'none' ||
          st.visibility === 'hidden' ||
          st.visibility === 'collapse' ||
          parseFloat(st.opacity || '1') < 0.05
        ) {
          continue;
        }
      } catch {
        // Ignore computed style errors in synthetic DOMs
      }
    }
    const r = el.getBoundingClientRect();
    if (!r || r.width < 4 || r.height < 4) continue;
    // Ignore full-screen modal scrims/wrappers so inner dialog cards remain precise obstacles
    if (r.width >= hostW * 0.88 && r.height >= hostH * 0.85) continue;
    rects.push({
      left: r.left - hostRect.left,
      top: r.top - hostRect.top,
      right: r.right - hostRect.left,
      bottom: r.bottom - hostRect.top
    });
  }

  return rects;
}

const RING_DIAG_NEAR = 0.5 - Math.SQRT1_2 * 0.5;
const RING_DIAG_FAR = 0.5 + Math.SQRT1_2 * 0.5;

const RETICLE_BADGE_CORNERS = Object.freeze([
  { id: 'top-left', rx: RING_DIAG_NEAR, ry: RING_DIAG_NEAR },
  { id: 'top-right', rx: RING_DIAG_FAR, ry: RING_DIAG_NEAR },
  { id: 'bottom-left', rx: RING_DIAG_NEAR, ry: RING_DIAG_FAR },
  { id: 'bottom-right', rx: RING_DIAG_FAR, ry: RING_DIAG_FAR }
]);

/**
 * Selects the clearest 45-degree perimeter quadrant (`top-left`, `top-right`,
 * `bottom-left`, or `bottom-right`) on the circular tool reticle for the lock/unlock
 * indicator dot. Defaults to `top-left` so it remains latched to the circle border and
 * well clear of the right-side mode rail on compact 320–360px portrait viewports,
 * flipping automatically whenever an obstacle or caption encroaches.
 *
 * @param {{
 *   ringRect: { left: number, top: number, right: number, bottom: number },
 *   viewportRect: { left: number, top: number, right: number, bottom: number },
 *   obstacles?: Array<{ left: number, top: number, right: number, bottom: number }>,
 *   badgeSizePx?: number,
 *   pad?: number,
 *   edgePad?: number
 * }} params
 * @returns {'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'}
 */
export function computeReticleBadgeCorner({
  ringRect,
  viewportRect,
  obstacles = [],
  badgeSizePx = 20,
  pad = 4,
  edgePad = 6
}) {
  if (!ringRect) return 'top-left';
  const rW = Math.max(0, ringRect.right - ringRect.left);
  const rH = Math.max(0, ringRect.bottom - ringRect.top);
  if (rW < 10 || rH < 10) return 'top-left';

  const half = Math.max(6, Number(badgeSizePx || 20) * 0.5);
  const safeLeft = (viewportRect?.left ?? 0) + edgePad;
  const safeTop = (viewportRect?.top ?? 0) + edgePad;
  const safeRight = (viewportRect?.right ?? 390) - edgePad;
  const safeBottom = (viewportRect?.bottom ?? 844) - edgePad;
  const validObstacles = (Array.isArray(obstacles) ? obstacles : []).filter(
    (o) => o && o.right > o.left + 1 && o.bottom > o.top + 1
  );

  let bestId = 'top-left';
  let bestScore = Infinity;
  for (let i = 0; i < RETICLE_BADGE_CORNERS.length; i += 1) {
    const corner = RETICLE_BADGE_CORNERS[i];
    const cx = ringRect.left + rW * corner.rx;
    const cy = ringRect.top + rH * corner.ry;
    const rect = { left: cx - half, top: cy - half, right: cx + half, bottom: cy + half };
    const clipX = Math.max(0, safeLeft - rect.left) + Math.max(0, rect.right - safeRight);
    const clipY = Math.max(0, safeTop - rect.top) + Math.max(0, rect.bottom - safeBottom);
    const outPenalty = (clipX + clipY) * 100;
    const overlap = totalObstacleOverlap(rect, validObstacles, pad);
    if (outPenalty === 0 && overlap === 0) {
      return /** @type {'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'} */ (corner.id);
    }
    const score = outPenalty + overlap + i * 0.01;
    if (score < bestScore) {
      bestScore = score;
      bestId = corner.id;
    }
  }
  return /** @type {'top-left' | 'top-right' | 'bottom-left' | 'bottom-right'} */ (bestId);
}
