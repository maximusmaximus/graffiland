/**
 * Collision-free 2D placement helper for floating map labels drawn on canvas overlays.
 * Prevents floating land labels from overlapping top/bottom HUD buttons (mode switchers,
 * compass pills, 90° rotate chips, scale bars, refit chips) or other floating land labels.
 */

export function rectsOverlap(a, b, pad = 4) {
  if (!a || !b) return false;
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * Builds standard HUD exclusion zones for a map stage of `(stageWidth, stageHeight)`
 * when exact DOM measurements are unavailable, or merges DOM-measured rects.
 */
export function buildDefaultHudReservedRects({
  stageWidth,
  stageHeight,
  topLeftWidth = 188,
  topRightWidth = 148,
  topHeight = 46,
  bottomLeftWidth = 110,
  bottomRightWidth = 88,
  bottomHeight = 42,
  measuredRects = []
}) {
  if (Array.isArray(measuredRects) && measuredRects.length > 0) {
    return measuredRects.filter(
      (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0
    );
  }
  const w = Math.max(160, Number(stageWidth || 0));
  const h = Math.max(120, Number(stageHeight || 0));
  return [
    { x: 0, y: 0, w: Math.min(w, topLeftWidth), h: topHeight },
    { x: Math.max(0, w - topRightWidth), y: 0, w: Math.min(w, topRightWidth), h: topHeight },
    { x: 0, y: Math.max(0, h - bottomHeight), w: Math.min(w, bottomLeftWidth), h: bottomHeight },
    {
      x: Math.max(0, w - bottomRightWidth),
      y: Math.max(0, h - bottomHeight),
      w: Math.min(w, bottomRightWidth),
      h: bottomHeight
    }
  ];
}

/**
 * Finds a collision-free `(x, y)` box position for a floating canvas label pill.
 * Returns `{ x, y, w, h, nudged: boolean }` or `null` if a secondary label cannot
 * fit cleanly without colliding with HUD controls or higher-priority labels.
 */
export function placeFloatingLabelRect({
  desiredX,
  desiredY,
  width,
  height,
  stageWidth,
  stageHeight,
  reservedRects = [],
  placedRects = [],
  avoidRects = [],
  isPrimary = false,
  edgeMargin = 8,
  topMinY = 48,
  bottomMargin = 42,
  gapPx = 5
}) {
  const sw = Number(stageWidth || 0);
  const sh = Number(stageHeight || 0);
  const w = Number(width || 0);
  const h = Number(height || 0);
  if (sw <= 0 || sh <= 0 || w <= 0 || h <= 0) return null;

  const validAvoidRects = Array.isArray(avoidRects)
    ? avoidRects.filter(
        (r) =>
          r &&
          Number.isFinite(Number(r.x)) &&
          Number.isFinite(Number(r.y)) &&
          Number(r.w) > 0 &&
          Number(r.h) > 0
      )
    : [];

  const minX = edgeMargin;
  const maxX = Math.max(minX, sw - w - edgeMargin);
  const rawMinY = Math.min(Math.max(edgeMargin, topMinY), Math.max(edgeMargin, sh - h - edgeMargin));
  const hardTopMinY = edgeMargin;
  const maxY = Math.max(rawMinY, sh - h - bottomMargin);
  const hardMaxY = Math.max(hardTopMinY, sh - h - edgeMargin);

  const clampX = (x) => Math.max(minX, Math.min(maxX, x));
  const clampY = (y) => Math.max(rawMinY, Math.min(maxY, y));
  const clampStageY = (y) => Math.max(hardTopMinY, Math.min(hardMaxY, y));

  const intersectionArea = (a, b, pad = 0) => {
    const xOverlap = Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x);
    if (xOverlap <= 0) return 0;
    const yOverlap = Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y);
    if (yOverlap <= 0) return 0;
    return xOverlap * yOverlap;
  };

  const collidesHudOrPlaced = (rect) => {
    for (const r of reservedRects) {
      if (rectsOverlap(rect, r, gapPx)) return true;
    }
    for (const p of placedRects) {
      if (rectsOverlap(rect, p, gapPx)) return true;
    }
    return false;
  };

  const collidesAvoid = (rect) => {
    for (const a of validAvoidRects) {
      if (rectsOverlap(rect, a, gapPx)) return true;
    }
    return false;
  };

  const collides = (rect) => collidesHudOrPlaced(rect) || collidesAvoid(rect);

  // For secondary labels whose anchor is way off-stage or deep inside top/bottom HUD band, reject early
  if (!isPrimary) {
    if (desiredX + w < 0 || desiredX > sw || desiredY + h < -8 || desiredY > sh + 8) {
      return null;
    }
  }

  const baseX = clampX(desiredX);
  const baseY = clampY(desiredY);

  // Build candidate pool: try strictly above avoidRects first (including top-center gap between
  // left/right HUD clusters), then strictly below avoidRects, then left/right flanks, then fan-out.
  const stepY = h + 8;
  const shiftHalf = Math.round(w * 0.55);
  const shiftWide = Math.round(w * 0.78);
  const candidates = [];
  const seenKeys = new Set();
  const pushCand = (x, y, nudged) => {
    const rx = Math.round(x);
    const ry = Math.round(y);
    const key = `${rx},${ry}`;
    if (seenKeys.has(key)) return;
    seenKeys.add(key);
    candidates.push({ x: rx, y: ry, nudged: Boolean(nudged) });
  };

  pushCand(baseX, baseY, Math.abs(baseX - desiredX) > 1 || Math.abs(baseY - desiredY) > 1);

  if (validAvoidRects.length > 0) {
    let aMinX = Infinity;
    let aMaxX = -Infinity;
    let aMinY = Infinity;
    let aMaxY = -Infinity;
    for (const r of validAvoidRects) {
      if (r.x < aMinX) aMinX = r.x;
      if (r.x + r.w > aMaxX) aMaxX = r.x + r.w;
      if (r.y < aMinY) aMinY = r.y;
      if (r.y + r.h > aMaxY) aMaxY = r.y + r.h;
    }
    const aboveClearY = aMinY - h - Math.max(8, gapPx + 3);
    const belowClearY = aMaxY + Math.max(8, gapPx + 3);
    const leftClearX = aMinX - w - Math.max(8, gapPx + 3);
    const rightClearX = aMaxX + Math.max(8, gapPx + 3);
    const midAvoidY = clampStageY((aMinY + aMaxY) * 0.5 - h * 0.5);

    // 1) Strictly ABOVE the land prism (even in the open top-center slot between left & right HUD chips)
    if (aboveClearY >= hardTopMinY) {
      pushCand(baseX, clampStageY(aboveClearY), true);
      pushCand(clampX((sw - w) / 2), clampStageY(aboveClearY), true);
      pushCand(clampX(baseX - shiftHalf), clampStageY(aboveClearY), true);
      pushCand(clampX(baseX + shiftHalf), clampStageY(aboveClearY), true);
    }
    // 2) Strictly BELOW the land prism (preferred fallback when roof sits near the top HUD!)
    if (belowClearY + h <= sh - edgeMargin) {
      pushCand(baseX, clampStageY(belowClearY), true);
      pushCand(clampX((sw - w) / 2), clampStageY(belowClearY), true);
      pushCand(clampX(baseX - shiftHalf), clampStageY(belowClearY), true);
      pushCand(clampX(baseX + shiftHalf), clampStageY(belowClearY), true);
    }
    // 3) Cleanly to the LEFT or RIGHT of the land prism
    if (leftClearX >= minX) {
      pushCand(clampX(leftClearX), midAvoidY, true);
      pushCand(clampX(leftClearX), clampStageY(aMinY), true);
      pushCand(clampX(leftClearX), clampStageY(aMaxY - h), true);
    }
    if (rightClearX <= maxX) {
      pushCand(clampX(rightClearX), midAvoidY, true);
      pushCand(clampX(rightClearX), clampStageY(aMinY), true);
      pushCand(clampX(rightClearX), clampStageY(aMaxY - h), true);
    }
  }

  pushCand(baseX, clampY(baseY - stepY), true);
  pushCand(baseX, clampY(baseY + stepY), true);
  pushCand(clampX(baseX - 36), baseY, true);
  pushCand(clampX(baseX + 36), baseY, true);
  pushCand(baseX, clampY(rawMinY + 4), true);
  pushCand(clampX(baseX - shiftHalf), clampY(baseY - stepY), true);
  pushCand(clampX(baseX + shiftHalf), clampY(baseY - stepY), true);
  pushCand(clampX(baseX - shiftHalf), clampY(baseY + stepY), true);
  pushCand(clampX(baseX + shiftHalf), clampY(baseY + stepY), true);
  pushCand(clampX(baseX - shiftWide), baseY, true);
  pushCand(clampX(baseX + shiftWide), baseY, true);
  pushCand(baseX, clampY(baseY + stepY * 2), true);
  pushCand(baseX, clampY(baseY - stepY * 2), true);
  pushCand(clampX(baseX - shiftHalf), clampY(baseY + stepY * 2), true);
  pushCand(clampX(baseX + shiftHalf), clampY(baseY + stepY * 2), true);

  for (const cand of candidates) {
    const rect = { x: cand.x, y: cand.y, w, h };
    if (!collides(rect)) {
      return { ...rect, nudged: cand.nudged };
    }
  }

  if (isPrimary) {
    // Primary label always renders — choose the candidate with the lowest overlap against its own land
    // and HUD controls so it NEVER sits blindly dead-center on top of its own land wireframe.
    let bestRect = null;
    let bestScore = Infinity;
    for (const cand of candidates) {
      const rect = { x: cand.x, y: cand.y, w, h };
      const hudPenalty = reservedRects.reduce((acc, r) => acc + intersectionArea(rect, r, 2), 0);
      const placedPenalty = placedRects.reduce((acc, r) => acc + intersectionArea(rect, r, 2), 0);
      const avoidPenalty = validAvoidRects.reduce((acc, r) => acc + intersectionArea(rect, r, 4), 0);
      const distPenalty = Math.hypot(cand.x - baseX, cand.y - baseY) * 0.05;
      const score = avoidPenalty * 10 + hudPenalty * 6 + placedPenalty * 4 + distPenalty;
      if (score < bestScore) {
        bestScore = score;
        bestRect = { ...rect, nudged: true };
      }
    }
    if (bestRect) return bestRect;
    return {
      x: clampX((sw - w) / 2),
      y: clampY(Math.max(rawMinY + 4, Math.min(maxY, baseY))),
      w,
      h,
      nudged: true
    };
  }

  // Secondary neighbor label couldn't fit without colliding with HUD or another label — suppress cleanly
  return null;
}
