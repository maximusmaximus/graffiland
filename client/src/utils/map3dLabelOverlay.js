import {
  extractSculptureBaseDimensions,
  extractSculptureScale,
  parcelLocalOffsetToWorldLatLng
} from '../../../shared/sculpturePlacement.mjs';
import { placeFloatingLabelRect, rectsOverlap } from './canvasLabelLayout.js';
import { buildSculptureOgShareUrl, buildSculptureShareUrl } from './clipboard.js';

export const ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE = 3;
export const ARTWORK_CALLOUT_UNCLUTTERED_MAX = 3;

/**
 * Returns true when a land has more than `maxUnclutteredLabels` (default 3) regular artworks,
 * so floating canvas labels should declutter into the bottom side-scrolling object menu.
 */
export function shouldDeclutterArtworkCallouts(
  sculptures = [],
  { maxUnclutteredLabels = ARTWORK_CALLOUT_UNCLUTTERED_MAX } = {}
) {
  const maxAllowed = Math.max(1, Number(maxUnclutteredLabels) || ARTWORK_CALLOUT_UNCLUTTERED_MAX);
  let regularCount = 0;
  for (const sc of sculptures || []) {
    if (!sc || sc.hidden || !sc.id || sc.isPendingPreview) continue;
    regularCount += 1;
    if (regularCount > maxAllowed) return true;
  }
  return false;
}

/**
 * Filters canvas floating artwork callouts to keep the 3D/2D stage clean:
 * - Up to 3 regular models: render all floating labels + leader lines.
 * - More than 3 regular models: suppress the cluttered multi-label cloud and render ONLY
 *   the currently selected model's label + leader line (plus any pending-approval previews),
 *   while all models remain navigable in the bottom side-scrolling object menu.
 */
export function selectVisibleCanvasCalloutSculptures(
  sculptures = [],
  { selectedSculptureId = '', maxUnclutteredLabels = ARTWORK_CALLOUT_UNCLUTTERED_MAX } = {}
) {
  const visible = (sculptures || []).filter((sc) => sc && !sc.hidden && sc.id);
  if (visible.length === 0) return [];
  if (!shouldDeclutterArtworkCallouts(visible, { maxUnclutteredLabels })) {
    return visible;
  }
  const selId = String(selectedSculptureId || '').trim();
  return visible.filter(
    (sc) => Boolean(sc.isPendingPreview) || (selId && String(sc.id) === selId)
  );
}

/**
 * Computes the clamped `scrollLeft` target that smoothly centers a selected tab/pill inside a
 * horizontal side-scrolling list.
 */
export function computeCenteredHorizontalScrollLeft({
  containerWidth = 0,
  scrollWidth = 0,
  itemOffsetLeft = 0,
  itemWidth = 0
} = {}) {
  const cw = Math.max(0, Number(containerWidth) || 0);
  const sw = Math.max(0, Number(scrollWidth) || 0);
  const maxScroll = Math.max(0, sw - cw);
  if (cw <= 0 || maxScroll <= 0) return 0;
  const left = Number(itemOffsetLeft) || 0;
  const width = Math.max(0, Number(itemWidth) || 0);
  const desired = left - (cw - width) * 0.5;
  return Math.round(Math.max(0, Math.min(maxScroll, desired)));
}

/**
 * Resolves the next or previous selectable regular artwork in circular order for the crowded
 * (>3 models) bottom object bar stepper.
 */
export function resolveAdjacentArtworkSelection(
  sculptures = [],
  currentSelectedId = '',
  direction = 1
) {
  const list = (sculptures || []).filter(
    (sc) => sc && !sc.hidden && !sc.isPendingPreview && sc.id
  );
  const total = list.length;
  if (total === 0) {
    return { sculpture: null, index: -1, total: 0 };
  }
  const curId = String(currentSelectedId || '').trim();
  const curIndex = curId ? list.findIndex((sc) => String(sc.id) === curId) : -1;
  const step = Number(direction) < 0 ? -1 : 1;
  let nextIndex;
  if (curIndex < 0) {
    nextIndex = step > 0 ? 0 : total - 1;
  } else {
    nextIndex = (curIndex + step + total) % total;
  }
  return {
    sculpture: list[nextIndex] || null,
    index: nextIndex,
    total
  };
}

const CALLOUT_FONT_FAMILY = '"Inter", "Segoe UI", system-ui, -apple-system, sans-serif';

/**
 * Estimates rendered pixel width of a bold proportional callout label title.
 * Uses a real 2D canvas `measureText` callback when provided for tight pixel-accurate
 * sizing; otherwise uses a proportional character-width model so narrow letters and
 * spaces never inflate pill widths into empty boxes.
 */
export function estimateCalloutTextWidthPx(title, fontSizePx = 10.5, measureTextFn = null) {
  const str = String(title || '').trim();
  if (!str) return 20;
  const size = Math.max(8, Number(fontSizePx) || 10.5);
  if (typeof measureTextFn === 'function') {
    try {
      const measured = Number(measureTextFn(str, `800 ${size}px ${CALLOUT_FONT_FAMILY}`));
      if (Number.isFinite(measured) && measured > 0) {
        return Math.max(16, Math.ceil(measured) + 2);
      }
    } catch {
      // fall through to proportional heuristic
    }
  }
  let units = 0;
  for (let i = 0; i < str.length; i += 1) {
    const ch = str[i];
    const code = ch.charCodeAt(0);
    if (ch === ' ') units += 0.3;
    else if ('iIljtf1.,:;!|\'`'.includes(ch)) units += 0.34;
    else if ('r()[]{}-/'.includes(ch)) units += 0.42;
    else if ('MWmw@#%&'.includes(ch)) units += 0.86;
    else if (code >= 65 && code <= 90) units += 0.67; // A-Z
    else if (code > 255) units += 0.96; // emoji / CJK / em-dash
    else units += 0.56; // lowercase / digits
  }
  return Math.max(16, Math.ceil(units * size * 1.04) + 2);
}

/**
 * Resolves typography, height, padding, and action button dimensions for artwork callouts.
 * Fewer than 3 objects on a land scale one size up (`large`); 3 or more stay compact (`compact`)
 * while tightly fitting each title's exact width.
 */
export function resolveArtworkCalloutSizing({
  objectCount = 1,
  viewportWidth = 400,
  isPendingPreview = false
} = {}) {
  const count = Math.max(0, Number(objectCount) || 0);
  const isNarrow = Number(viewportWidth) < 520;
  if (isPendingPreview) {
    return {
      sizeTier: 'preview-lg',
      isLarge: true,
      isPreviewLarge: true,
      fontSizePx: isNarrow ? 14.5 : 15,
      labelHeight: isNarrow ? 40 : 42,
      actionBtnPx: isNarrow ? 34 : 36,
      textPadX: isNarrow ? 22 : 24,
      borderChromePx: 6,
      previewBadgePx: isNarrow ? 82 : 86
    };
  }
  const isLarge = count > 0 && count < ARTWORK_CALLOUT_LARGE_MAX_EXCLUSIVE;
  if (isLarge) {
    return {
      sizeTier: 'large',
      isLarge: true,
      isPreviewLarge: false,
      fontSizePx: isNarrow ? 12.5 : 13,
      labelHeight: isNarrow ? 32 : 34,
      actionBtnPx: isNarrow ? 28 : 30,
      textPadX: isNarrow ? 18 : 20,
      borderChromePx: 6,
      previewBadgePx: 0
    };
  }
  return {
    sizeTier: 'compact',
    isLarge: false,
    isPreviewLarge: false,
    fontSizePx: isNarrow ? 9.5 : 10.5,
    labelHeight: isNarrow ? 26 : 28,
    actionBtnPx: isNarrow ? 22 : 26,
    textPadX: isNarrow ? 10 : 14,
    borderChromePx: 4,
    previewBadgePx: 0
  };
}

/**
 * Shared 2D canvas overlay helper for 3D map wireframes.
 * Always called in Pass 2 (after all prism wireframes and gizmos are drawn)
 * so floating labels sit strictly on top of wireframes with a thin arrow
 * connecting cleanly to the exact top center of the land boundary.
 */

export function getPrismLabelAnchor(geom) {
  if (!geom || !Array.isArray(geom.bottom) || geom.bottom.length < 4) return null;
  const { bottom, top, topCenter } = geom;
  const baseCenter = {
    x: (bottom[0].x + bottom[1].x + bottom[2].x + bottom[3].x) / 4,
    y: (bottom[0].y + bottom[1].y + bottom[2].y + bottom[3].y) / 4
  };
  const roofCenter =
    topCenter && Number.isFinite(topCenter.x) && Number.isFinite(topCenter.y)
      ? topCenter
      : {
          x: (top[0].x + top[1].x + top[2].x + top[3].x) / 4,
          y: (top[0].y + top[1].y + top[2].y + top[3].y) / 4
        };
  const highestTopY = Math.min(
    roofCenter.y,
    ...top.map((pt) => (Number.isFinite(pt.y) ? pt.y : roofCenter.y))
  );
  const visible =
    (topCenter ? topCenter.visible !== false : true) &&
    Number.isFinite(baseCenter.x) &&
    Number.isFinite(baseCenter.y) &&
    Number.isFinite(roofCenter.x) &&
    Number.isFinite(highestTopY);

  return {
    visible,
    baseCenter,
    roofCenter,
    highestTopY
  };
}

function normalizeObstacleRect(r) {
  if (!r || typeof r !== 'object') return null;
  const x = Number(r.x);
  const y = Number(r.y);
  const w = Number(r.w ?? r.width);
  const h = Number(r.h ?? r.height);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(w) || !Number.isFinite(h)) {
    return null;
  }
  if (w <= 0 || h <= 0) return null;
  return { x, y, w, h };
}

export function pointInsideRect(x, y, rect, pad = 0) {
  const r = normalizeObstacleRect(rect);
  if (!r || !Number.isFinite(x) || !Number.isFinite(y)) return false;
  return (
    x >= r.x - pad &&
    x <= r.x + r.w + pad &&
    y >= r.y - pad &&
    y <= r.y + r.h + pad
  );
}

/**
 * Liang-Barsky exact clipped length of segment (ax,ay)->(bx,by) inside `rect` padded by `pad`.
 */
export function computeSegmentRectOverlapLen(ax, ay, bx, by, rect, pad = 2) {
  const r = normalizeObstacleRect(rect);
  if (!r) return 0;
  const minX = r.x - pad;
  const maxX = r.x + r.w + pad;
  const minY = r.y - pad;
  const maxY = r.y + r.h + pad;
  const dx = bx - ax;
  const dy = by - ay;
  const segLen = Math.hypot(dx, dy);
  if (segLen < 1e-4) {
    return ax > minX && ax < maxX && ay > minY && ay < maxY ? 1 : 0;
  }

  let t0 = 0;
  let t1 = 1;
  const clip = (p, q) => {
    if (Math.abs(p) < 1e-9) return q >= 0;
    const t = q / p;
    if (p < 0) {
      if (t > t1) return false;
      if (t > t0) t0 = t;
    } else {
      if (t < t0) return false;
      if (t < t1) t1 = t;
    }
    return true;
  };

  if (
    clip(-dx, ax - minX) &&
    clip(dx, maxX - ax) &&
    clip(-dy, ay - minY) &&
    clip(dy, maxY - ay)
  ) {
    if (t1 <= t0) return 0;
    return (t1 - t0) * segLen;
  }
  return 0;
}

/**
 * Returns true when segment (ax,ay)->(bx,by) meaningfully crosses `rect` (padded by `pad`).
 * Grazing touches of <= 0.5px at a border exit point do not count as overlap.
 */
export function segmentIntersectsRect(ax, ay, bx, by, rect, pad = 2) {
  return computeSegmentRectOverlapLen(ax, ay, bx, by, rect, pad) > 0.5;
}

function dedupePolylinePoints(rawPts) {
  const out = [];
  for (const pt of rawPts || []) {
    if (!pt) continue;
    const x = Number(pt.x);
    const y = Number(pt.y);
    if (!Number.isFinite(x) || !Number.isFinite(y)) continue;
    if (out.length === 0 || Math.hypot(x - out[out.length - 1].x, y - out[out.length - 1].y) >= 0.6) {
      out.push({ x: Math.round(x * 10) / 10, y: Math.round(y * 10) / 10 });
    }
  }
  if (out.length <= 2) return out;
  const pruned = [out[0]];
  for (let i = 1; i < out.length - 1; i += 1) {
    const prev = pruned[pruned.length - 1];
    const cur = out[i];
    const next = out[i + 1];
    const cross = Math.abs((cur.x - prev.x) * (next.y - prev.y) - (cur.y - prev.y) * (next.x - prev.x));
    const baseLen = Math.hypot(next.x - prev.x, next.y - prev.y);
    if (baseLen > 1e-3 && cross / baseLen < 0.25) {
      const dot = (cur.x - prev.x) * (next.x - cur.x) + (cur.y - prev.y) * (next.y - cur.y);
      if (dot >= 0) continue;
    }
    pruned.push(cur);
  }
  pruned.push(out[out.length - 1]);
  return pruned;
}

/**
 * Routes a leader polyline `[from, (elbow), target]` strictly around label obstacle rectangles
 * so label lines never cross over floating land labels, sibling callout pills, or neighbor tags.
 * Keeps the original path untouched whenever zero segments intersect any obstacle.
 */
export function routeLeaderPolyline(
  points,
  obstacleRects = [],
  { pad = 3, clearance = 6, viewportWidth = 0, viewportHeight = 0 } = {}
) {
  const base = dedupePolylinePoints(points);
  if (base.length < 2 || !Array.isArray(obstacleRects) || obstacleRects.length === 0) {
    return base;
  }

  const startPt = base[0];
  const endPt = base[base.length - 1];
  const validObstacles = [];
  for (const raw of obstacleRects) {
    const r = normalizeObstacleRect(raw);
    if (!r) continue;
    // Ignore rects strictly containing an endpoint (e.g. degenerate extreme overlap on target dot)
    if (pointInsideRect(startPt.x, startPt.y, r, -0.5) || pointInsideRect(endPt.x, endPt.y, r, -0.5)) {
      continue;
    }
    validObstacles.push(r);
  }
  if (validObstacles.length === 0) return base;

  const vw = Number(viewportWidth) || 0;
  const vh = Number(viewportHeight) || 0;
  const effClear = Math.max(pad + 2, clearance);

  const evalPath = (rawPts) => {
    const pts = dedupePolylinePoints(rawPts);
    if (pts.length < 2) return null;
    const hitIndices = new Set();
    let overlapLen = 0;
    let totalLen = 0;
    let oobPenalty = 0;
    for (let i = 0; i < pts.length; i += 1) {
      const p = pts[i];
      if (vw > 0) {
        if (p.x < 2) oobPenalty += 2 - p.x;
        else if (p.x > vw - 2) oobPenalty += p.x - (vw - 2);
      }
      if (vh > 0) {
        if (p.y < 2) oobPenalty += 2 - p.y;
        else if (p.y > vh - 2) oobPenalty += p.y - (vh - 2);
      }
      if (i === 0) continue;
      const a = pts[i - 1];
      totalLen += Math.hypot(p.x - a.x, p.y - a.y);
      for (let j = 0; j < validObstacles.length; j += 1) {
        const ov = computeSegmentRectOverlapLen(a.x, a.y, p.x, p.y, validObstacles[j], pad);
        if (ov > 0.5) {
          hitIndices.add(j);
          overlapLen += ov;
        }
      }
    }
    return {
      pts,
      hitIndices,
      hitCount: hitIndices.size,
      overlapLen,
      oobPenalty,
      totalLen,
      bends: Math.max(0, pts.length - 2)
    };
  };

  const baseEval = evalPath(base);
  if (!baseEval || baseEval.hitCount === 0) {
    return base;
  }

  const isBetter = (a, b) => {
    if (!b) return true;
    if (a.hitCount !== b.hitCount) return a.hitCount < b.hitCount;
    if (Math.abs(a.overlapLen - b.overlapLen) > 0.5) return a.overlapLen < b.overlapLen;
    if (Math.abs(a.oobPenalty - b.oobPenalty) > 0.5) return a.oobPenalty < b.oobPenalty;
    const costA = a.totalLen + a.bends * 6;
    const costB = b.totalLen + b.bends * 6;
    return costA < costB;
  };

  const clampX = (x) => (vw > 12 ? Math.max(2, Math.min(vw - 2, x)) : x);
  const clampY = (y) => (vh > 12 ? Math.max(2, Math.min(vh - 2, y)) : y);

  const hasClearStub =
    base.length >= 3 &&
    !validObstacles.some((r) => segmentIntersectsRect(base[0].x, base[0].y, base[1].x, base[1].y, r, pad));
  const origins = hasClearStub
    ? [
        { prefix: [base[0], base[1]], anchor: base[1] },
        { prefix: [base[0]], anchor: base[0] }
      ]
    : [{ prefix: [base[0]], anchor: base[0] }];

  const buildDetoursForBox = (box) => {
    const leftX = box.minX - effClear;
    const rightX = box.maxX + effClear;
    const topY = box.minY - effClear;
    const botY = box.maxY + effClear;
    const cands = [];
    for (const { prefix, anchor } of origins) {
      const xs = [leftX, rightX];
      const ys = [topY, botY];
      for (const rawX of xs) {
        const bx = clampX(rawX);
        cands.push([...prefix, { x: bx, y: anchor.y }, { x: bx, y: endPt.y }, endPt]);
        cands.push([...prefix, { x: bx, y: anchor.y }, endPt]);
        cands.push([...prefix, { x: bx, y: endPt.y }, endPt]);
        cands.push([...prefix, { x: bx, y: clampY(topY) }, endPt]);
        cands.push([...prefix, { x: bx, y: clampY(botY) }, endPt]);
      }
      for (const rawY of ys) {
        const by = clampY(rawY);
        cands.push([...prefix, { x: anchor.x, y: by }, { x: endPt.x, y: by }, endPt]);
        cands.push([...prefix, { x: anchor.x, y: by }, endPt]);
        cands.push([...prefix, { x: endPt.x, y: by }, endPt]);
      }
    }
    return cands;
  };

  const unionRects = (indices) => {
    let minX = Infinity;
    let maxX = -Infinity;
    let minY = Infinity;
    let maxY = -Infinity;
    for (const idx of indices) {
      const r = validObstacles[idx];
      if (!r) continue;
      if (r.x < minX) minX = r.x;
      if (r.x + r.w > maxX) maxX = r.x + r.w;
      if (r.y < minY) minY = r.y;
      if (r.y + r.h > maxY) maxY = r.y + r.h;
    }
    return { minX, maxX, minY, maxY };
  };

  let best = baseEval;
  const activeHitSet = new Set(baseEval.hitIndices);

  for (let round = 0; round < 3; round += 1) {
    const boxesToTry = [unionRects(activeHitSet)];
    if (round === 0 && activeHitSet.size > 1) {
      for (const idx of activeHitSet) {
        boxesToTry.push(unionRects([idx]));
      }
    }
    let roundBest = best;
    for (const box of boxesToTry) {
      for (const cand of buildDetoursForBox(box)) {
        const ev = evalPath(cand);
        if (ev && isBetter(ev, roundBest)) {
          roundBest = ev;
        }
      }
    }
    best = roundBest;
    if (best.hitCount === 0) break;
    const prevSize = activeHitSet.size;
    for (const idx of best.hitIndices) activeHitSet.add(idx);
    if (activeHitSet.size === prevSize) break;
  }

  return best.pts;
}

/**
 * Formats an array of `{ x, y }` leader waypoints into an SVG `<polyline points="...">` string.
 */
export function formatLeaderPolylinePoints(points) {
  if (!Array.isArray(points) || points.length === 0) return '';
  return points
    .filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)))
    .map((p) => `${Math.round(Number(p.x) * 10) / 10},${Math.round(Number(p.y) * 10) / 10}`)
    .join(' ');
}

/**
 * Applies an `evenodd` canvas clip path subtracting all rounded label rectangles in `excludeRects`
 * so no leader line stroke, dark halo, glow shadow, or arrowhead can ever paint inside any label.
 */
export function applyLabelCutoutClip(
  ctx,
  excludeRects = [],
  { pad = 2, radius = 7, canvasWidth = 0, canvasHeight = 0 } = {}
) {
  if (!ctx || typeof ctx.clip !== 'function' || !Array.isArray(excludeRects) || excludeRects.length === 0) {
    return false;
  }
  const rects = [];
  for (const raw of excludeRects) {
    const r = normalizeObstacleRect(raw);
    if (r) rects.push(r);
  }
  if (rects.length === 0) return false;

  const w = Math.max(Number(canvasWidth) || 0, Number(ctx.canvas?.clientWidth) || 0, Number(ctx.canvas?.width) || 0, 2400);
  const h = Math.max(Number(canvasHeight) || 0, Number(ctx.canvas?.clientHeight) || 0, Number(ctx.canvas?.height) || 0, 2400);
  ctx.beginPath();
  ctx.rect(-1000, -1000, w + 2000, h + 2000);
  for (const r of rects) {
    const rx = r.x - pad;
    const ry = r.y - pad;
    const rw = r.w + pad * 2;
    const rh = r.h + pad * 2;
    const rad = Math.max(0, Math.min(radius, rw * 0.5, rh * 0.5));
    if (typeof ctx.roundRect === 'function') {
      ctx.roundRect(rx, ry, rw, rh, rad);
    } else {
      ctx.rect(rx, ry, rw, rh);
    }
  }
  ctx.clip('evenodd');
  return true;
}

/**
 * Draws only the thin glowing arrow connecting a land's exact center
 * up to a target point (e.g. the edge of a floating label pill).
 * When `excludeRects` is supplied, routes around and clips strictly outside those label boxes.
 */
export function drawFloatingCenterArrow(
  ctx,
  {
    fromX,
    fromY,
    toX,
    toY,
    color = '#00f5d4',
    dotColor = '#ffffff',
    excludeRects = null,
    leaderPoints = null,
    viewportWidth = 0,
    viewportHeight = 0
  }
) {
  if (!ctx) return;
  if (
    !Number.isFinite(fromX) ||
    !Number.isFinite(fromY) ||
    !Number.isFinite(toX) ||
    !Number.isFinite(toY)
  ) {
    return;
  }

  const basePts =
    Array.isArray(leaderPoints) && leaderPoints.length >= 2
      ? dedupePolylinePoints(leaderPoints)
      : [{ x: fromX, y: fromY }, { x: toX, y: toY }];
  const hasExcludes = Array.isArray(excludeRects) && excludeRects.length > 0;
  const pts = hasExcludes
    ? routeLeaderPolyline(basePts, excludeRects, {
        pad: 3,
        clearance: 6,
        viewportWidth,
        viewportHeight
      })
    : basePts;

  const endPt = pts[pts.length - 1];
  const prevPt = pts[Math.max(0, pts.length - 2)];
  const dx = endPt.x - prevPt.x;
  const dy = endPt.y - prevPt.y;
  const totalDist = Math.hypot(toX - fromX, toY - fromY);
  if (totalDist < 4) return;

  const tracePath = () => {
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
  };

  ctx.save();
  if (hasExcludes) {
    applyLabelCutoutClip(ctx, excludeRects, {
      pad: 2,
      canvasWidth: viewportWidth,
      canvasHeight: viewportHeight
    });
  }
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';
  // Dark halo stroke for crisp contrast over bright map tiles or wireframes
  ctx.strokeStyle = 'rgba(4, 10, 20, 0.78)';
  ctx.lineWidth = 2.8;
  tracePath();
  ctx.stroke();

  // Thin glowing leader stem
  ctx.strokeStyle = color;
  ctx.lineWidth = 1.25;
  ctx.shadowColor = color;
  ctx.shadowBlur = 6;
  tracePath();
  ctx.stroke();

  // Crisp small arrowhead pointing toward the land center (toX, toY)
  if (Math.hypot(dx, dy) >= 2) {
    const angle = Math.atan2(dy, dx);
    const headLen = 5.5;
    const spread = 0.5;
    ctx.fillStyle = color;
    ctx.beginPath();
    ctx.moveTo(endPt.x, endPt.y);
    ctx.lineTo(
      endPt.x - headLen * Math.cos(angle - spread),
      endPt.y - headLen * Math.sin(angle - spread)
    );
    ctx.lineTo(
      endPt.x - headLen * Math.cos(angle + spread),
      endPt.y - headLen * Math.sin(angle + spread)
    );
    ctx.closePath();
    ctx.fill();
  }

  // Subtle center anchor dot
  ctx.shadowBlur = 4;
  ctx.fillStyle = dotColor;
  ctx.beginPath();
  ctx.arc(endPt.x, endPt.y, 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}

function buildGeomScreenBounds(geom) {
  if (!geom) return null;
  const pts = [
    ...(Array.isArray(geom.top) ? geom.top : []),
    ...(Array.isArray(geom.bottom) ? geom.bottom : [])
  ].filter((p) => p && Number.isFinite(Number(p.x)) && Number.isFinite(Number(p.y)));
  if (pts.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of pts) {
    const x = Number(p.x);
    const y = Number(p.y);
    if (x < minX) minX = x;
    if (x > maxX) maxX = x;
    if (y < minY) minY = y;
    if (y > maxY) maxY = y;
  }
  if (!Number.isFinite(minX) || !Number.isFinite(minY)) return null;
  return {
    x: minX,
    y: minY,
    w: Math.max(4, maxX - minX),
    h: Math.max(4, maxY - minY),
    minX,
    maxX,
    minY,
    maxY
  };
}

/**
 * Computes non-overlapping placement & leader anchor coordinates for a floating canvas land label
 * without painting yet, so callers can route & draw all leader lines underneath all label pills.
 */
export function planFloatingLandLabel(
  ctx,
  geom,
  {
    label = '',
    outerColor = '#00f5d4',
    innerColor = '#eafffc',
    liftPx = 20,
    minY = 12,
    font = '',
    stageWidth = 0,
    stageHeight = 0,
    reservedRects = null,
    placedRects = null,
    avoidRects = null,
    objectRects = null,
    isPrimary = false,
    opacity = 1
  }
) {
  const clampedOpacity = Math.max(0, Math.min(1, Number(opacity ?? 1)));
  if (!ctx || !label || clampedOpacity <= 0.04) return null;
  const anchor = getPrismLabelAnchor(geom);
  if (!anchor || !anchor.visible) return null;

  const fontSizePx = isPrimary ? 12.5 : 10.5;
  const resolvedFont =
    font ||
    `${isPrimary ? 800 : 700} ${fontSizePx}px "JetBrains Mono", ui-monospace, monospace`;

  ctx.save();
  ctx.font = resolvedFont;
  const textW = ctx.measureText(label).width;
  ctx.restore();

  const padX = isPrimary ? 11 : 8;
  const boxW = textW + padX * 2;
  const boxH = isPrimary ? 25 : 20;
  const ownPrismRect = buildGeomScreenBounds(geom);
  const combinedAvoidRects = [
    ...(ownPrismRect ? [ownPrismRect] : []),
    ...(Array.isArray(avoidRects) ? avoidRects : []),
    ...(Array.isArray(objectRects) ? objectRects : [])
  ];

  const desiredTopY = anchor.highestTopY - boxH - liftPx;
  let bx = anchor.roofCenter.x - boxW / 2;
  let by = Math.max(minY, desiredTopY);

  if (
    stageWidth > 0 &&
    stageHeight > 0 &&
    (Array.isArray(reservedRects) || Array.isArray(placedRects) || combinedAvoidRects.length > 0)
  ) {
    const placed = placeFloatingLabelRect({
      desiredX: bx,
      desiredY: desiredTopY,
      width: boxW,
      height: boxH,
      stageWidth,
      stageHeight,
      reservedRects: reservedRects || [],
      placedRects: placedRects || [],
      avoidRects: combinedAvoidRects,
      isPrimary,
      topMinY: minY
    });
    if (!placed) return null;
    bx = placed.x;
    by = placed.y;
    if (Array.isArray(placedRects)) {
      placedRects.push({ x: bx, y: by, w: boxW, h: boxH });
    }
  } else if (ownPrismRect && by + boxH + 4 > ownPrismRect.minY) {
    // Even without stage bounds, never let the clamped label sit on top of its own land prism
    const belowY = ownPrismRect.maxY + 10;
    if (stageHeight <= 0 || belowY + boxH <= stageHeight - 8) {
      by = belowY;
    }
  }

  const pillCenterX = bx + boxW / 2;
  const pillCenterY = by + boxH / 2;
  const placedBelowPrism = Boolean(
    ownPrismRect && by >= ownPrismRect.minY + ownPrismRect.h * 0.5
  );
  const arrowTargetX = placedBelowPrism ? anchor.baseCenter.x : anchor.roofCenter.x;
  const arrowTargetY = placedBelowPrism ? anchor.baseCenter.y : anchor.roofCenter.y;
  const edgeExit = computeRectEdgeExitPoint(
    pillCenterX,
    pillCenterY,
    boxW / 2,
    boxH / 2,
    arrowTargetX,
    arrowTargetY
  );

  return {
    x: bx,
    y: by,
    width: boxW,
    height: boxH,
    rect: { x: bx, y: by, w: boxW, h: boxH },
    pillCenterX,
    pillCenterY,
    fromX: edgeExit.fromX,
    fromY: edgeExit.fromY,
    toX: arrowTargetX,
    toY: arrowTargetY,
    label,
    outerColor,
    innerColor,
    font: resolvedFont,
    fontSizePx,
    isPrimary,
    opacity: clampedOpacity,
    stageWidth,
    stageHeight,
    placement: placedBelowPrism ? 'south' : 'north',
    anchor
  };
}

/**
 * Draws only the leader arrow stem for a planned floating canvas land label,
 * routed around and clipped strictly outside `excludeRects`.
 */
export function drawFloatingLandLabelArrow(ctx, planned, { excludeRects = null } = {}) {
  if (!ctx || !planned) return;
  ctx.save();
  ctx.globalAlpha *= planned.opacity;
  drawFloatingCenterArrow(ctx, {
    fromX: planned.fromX,
    fromY: planned.fromY,
    toX: planned.toX,
    toY: planned.toY,
    color: planned.outerColor,
    dotColor: planned.innerColor,
    excludeRects,
    viewportWidth: planned.stageWidth,
    viewportHeight: planned.stageHeight
  });
  ctx.restore();
}

/**
 * Draws only the opaque glowing rounded pill + text for a planned floating canvas land label.
 * Call after all leader lines are drawn so no line ever renders over a label pill.
 */
export function drawFloatingLandLabelPill(ctx, planned) {
  if (!ctx || !planned) return;
  ctx.save();
  ctx.globalAlpha *= planned.opacity;
  ctx.font = planned.font;
  ctx.fillStyle = planned.isPrimary ? 'rgba(6, 10, 22, 0.96)' : 'rgba(6, 10, 20, 0.92)';
  ctx.strokeStyle = planned.outerColor;
  ctx.lineWidth = planned.isPrimary ? 1.75 : 1.15;
  ctx.shadowColor = planned.isPrimary ? planned.outerColor : 'rgba(0, 0, 0, 0.55)';
  ctx.shadowBlur = planned.isPrimary ? 12 : 8;
  ctx.beginPath();
  if (typeof ctx.roundRect === 'function') {
    ctx.roundRect(planned.x, planned.y, planned.width, planned.height, planned.isPrimary ? 8 : 6);
  } else {
    ctx.rect(planned.x, planned.y, planned.width, planned.height);
  }
  ctx.fill();
  ctx.shadowBlur = 0;
  ctx.stroke();

  ctx.fillStyle = planned.innerColor;
  ctx.textAlign = 'center';
  ctx.textBaseline = 'middle';
  ctx.fillText(planned.label, planned.pillCenterX, planned.y + planned.height / 2 + 0.5);
  ctx.restore();
}

/**
 * Draws a floating pill label cleanly clear of its own 3D wireframe prism and objects,
 * with a thin arrow pointing to the top center (when above) or base center (when below).
 */
export function drawFloatingLandLabel(ctx, geom, options = {}) {
  const planned = planFloatingLandLabel(ctx, geom, options);
  if (!planned) return null;
  const stemExcludes = Array.isArray(options.excludeRects)
    ? options.excludeRects
    : Array.isArray(options.placedRects) && options.placedRects.length > 1
      ? options.placedRects.filter(
          (r) =>
            r &&
            (Math.abs(r.x - planned.x) > 0.5 ||
              Math.abs(r.y - planned.y) > 0.5 ||
              Math.abs((r.w ?? r.width) - planned.width) > 0.5)
        )
      : null;
  drawFloatingLandLabelArrow(ctx, planned, { excludeRects: stemExcludes });
  drawFloatingLandLabelPill(ctx, planned);

  return {
    x: planned.x,
    y: planned.y,
    width: planned.width,
    height: planned.height,
    fontSizePx: planned.fontSizePx,
    isPrimary: planned.isPrimary,
    placement: planned.placement,
    anchor: planned.anchor
  };
}

/**
 * Computes screen placement for a clickable HTML land label floating strictly clear of
 * its own 3D prism wireframe and projected 3D objects, clamped cleanly inside viewport bounds.
 * When top placement would overlap the land prism or projected 3D objects while clear space
 * exists below the land prism, shifts the label cleanly below instead.
 */
export function computeFloatingLandLabelBox(
  geom,
  {
    viewportWidth = 400,
    viewportHeight = 0,
    liftPx = 22,
    minY = 52,
    bottomInsetPx = 46,
    pillHeight = 28,
    approxWidth = 170,
    objectRects = []
  } = {}
) {
  const anchor = getPrismLabelAnchor(geom);
  if (!anchor || !anchor.visible) return null;
  const halfW = approxWidth / 2;
  const minCenterX = Math.min(viewportWidth / 2, halfW + 10);
  const maxCenterX = Math.max(viewportWidth / 2, viewportWidth - halfW - 10);
  const centerX = Math.max(minCenterX, Math.min(maxCenterX, anchor.roofCenter.x));
  const topY = Math.max(minY, anchor.highestTopY - pillHeight - liftPx);

  const ownPrismRect = buildGeomScreenBounds(geom);
  const validObjRects = Array.isArray(objectRects)
    ? objectRects.filter(
        (r) =>
          r &&
          Number.isFinite(Number(r.x)) &&
          Number.isFinite(Number(r.y)) &&
          Number(r.w) > 0 &&
          Number(r.h) > 0
      )
    : [];
  const checkRects = [...(ownPrismRect ? [ownPrismRect] : []), ...validObjRects];

  if (checkRects.length > 0 && viewportHeight > minY + pillHeight + bottomInsetPx + 12) {
    const topRect = { x: centerX - halfW, y: topY, w: approxWidth, h: pillHeight };
    const topOverlap = checkRects.reduce(
      (sum, r) => sum + computeRectIntersectionArea(topRect, r, 4),
      0
    );
    if (topOverlap > 0) {
      const lowestBottomY = Math.max(
        anchor.baseCenter.y,
        ownPrismRect ? ownPrismRect.maxY : anchor.baseCenter.y,
        ...(geom.bottom || []).map((pt) => (Number.isFinite(pt?.y) ? pt.y : anchor.baseCenter.y))
      );
      const maxBottomY = viewportHeight - bottomInsetPx - pillHeight;
      const belowY = Math.min(maxBottomY, Math.max(minY, lowestBottomY + 10));
      const belowRect = { x: centerX - halfW, y: belowY, w: approxWidth, h: pillHeight };
      const belowOverlap = checkRects.reduce(
        (sum, r) => sum + computeRectIntersectionArea(belowRect, r, 4),
        0
      );
      if (belowY >= minY && belowOverlap < topOverlap) {
        return {
          centerX,
          y: belowY,
          height: pillHeight,
          fromX: centerX,
          fromY: belowY,
          toX: anchor.baseCenter.x,
          toY: anchor.baseCenter.y,
          placement: 'south',
          anchor
        };
      }
    }
  }

  return {
    centerX,
    y: topY,
    height: pillHeight,
    fromX: centerX,
    fromY: topY + pillHeight,
    toX: anchor.roofCenter.x,
    toY: anchor.roofCenter.y,
    placement: 'north',
    anchor
  };
}

function computeRectIntersectionArea(a, b, pad = 0) {
  if (!a || !b) return 0;
  const xOverlap = Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x);
  if (xOverlap <= 0) return 0;
  const yOverlap = Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y);
  if (yOverlap <= 0) return 0;
  return xOverlap * yOverlap;
}

function computeRectEdgeExitPoint(cx, cy, halfW, halfH, targetX, targetY) {
  const dx = targetX - cx;
  const dy = targetY - cy;
  if (Math.hypot(dx, dy) < 1) {
    return { fromX: cx, fromY: cy + halfH };
  }
  const scaleX = Math.abs(dx) > 1e-4 ? halfW / Math.abs(dx) : Infinity;
  const scaleY = Math.abs(dy) > 1e-4 ? halfH / Math.abs(dy) : Infinity;
  const t = Math.min(scaleX, scaleY, 1);
  return {
    fromX: cx + dx * t,
    fromY: cy + dy * t
  };
}

/**
 * Plans angled, non-overlapping screen placement for desktop 3D map land labels so
 * unselected lands display crisp clickable name pills connected by clean angled leader
 * lines, nearby/distant lands fan outward cleanly without colliding, and focused land
 * action bars stay legible and unobstructed.
 */
export function planAngledLandLabelPlacement({
  anchor,
  labelWidth = 140,
  labelHeight = 30,
  viewportWidth = 900,
  viewportHeight = 600,
  placedRects = [],
  reservedRects = [],
  isFocused = false,
  clusterCenter = null,
  minTopY = 58,
  marginPx = 12
}) {
  if (!anchor || !anchor.roofCenter) return null;
  const tx = Number(anchor.roofCenter.x);
  const ty = Number(anchor.roofCenter.y);
  const highestTopY = Number.isFinite(Number(anchor.highestTopY))
    ? Math.min(Number(anchor.highestTopY), ty)
    : ty;
  if (!Number.isFinite(tx) || !Number.isFinite(ty)) return null;

  const w = Math.max(120, Number(viewportWidth) || 900);
  const h = Math.max(120, Number(viewportHeight) || 600);
  const halfW = Math.max(24, Number(labelWidth) || 140) / 2;
  const halfH = Math.max(14, Number(labelHeight) || 30) / 2;
  const minCx = Math.min(w * 0.5, marginPx + halfW);
  const maxCx = Math.max(w * 0.5, w - marginPx - halfW);
  const minCy = Math.min(h * 0.5, Math.max(marginPx, minTopY) + halfH);
  const maxCy = Math.max(h * 0.5, h - marginPx - halfH);

  // Preferred outward angle away from cluster centroid so dense/distant lands fan cleanly apart
  let outwardDeg = null;
  if (
    !isFocused &&
    clusterCenter &&
    Number.isFinite(clusterCenter.x) &&
    Number.isFinite(clusterCenter.y)
  ) {
    const cdx = tx - clusterCenter.x;
    const cdy = ty - clusterCenter.y;
    if (Math.hypot(cdx, cdy) > 10) {
      // 0 deg = straight up (0, -1), +deg = right, -deg = left
      outwardDeg = (Math.atan2(cdx, -cdy) * 180) / Math.PI;
    }
  }

  const baseAngles = isFocused
    ? [0, -22, 22, -45, 45, -68, 68, -94, 94, -126, 126, 180]
    : [0, -28, 28, -54, 54, -78, 78, -104, 104, -134, 134, 180];
  const candidateAngles =
    outwardDeg !== null ? [Math.round(outwardDeg), ...baseAngles] : baseAngles;

  const roofLift = Math.max(0, ty - highestTopY);
  const baseRadius = Math.max(30, roofLift + halfH + (isFocused ? 20 : 18));
  const radialRings = isFocused
    ? [baseRadius, baseRadius + 46, baseRadius + 96]
    : [baseRadius, baseRadius + 44, baseRadius + 92, baseRadius + 142];

  const angleDiff = (a, b) => {
    let d = ((a - b + 540) % 360) - 180;
    if (d < -180) d += 360;
    return Math.abs(d);
  };

  let best = null;
  for (let ringIdx = 0; ringIdx < radialRings.length; ringIdx++) {
    const radius = radialRings[ringIdx];
    for (let ai = 0; ai < candidateAngles.length; ai++) {
      const deg = candidateAngles[ai];
      const rad = (deg * Math.PI) / 180;
      // Scale horizontal reach gently by halfW so angled side labels clear the prism cleanly
      const reachX = radius + Math.abs(Math.sin(rad)) * Math.min(halfW * 0.72, 62);
      const reachY = radius + Math.abs(Math.cos(rad)) * (halfH * 0.25);
      const rawCx = tx + Math.sin(rad) * reachX;
      const rawCy = ty - Math.cos(rad) * reachY;
      const cx = Math.max(minCx, Math.min(maxCx, rawCx));
      const cy = Math.max(minCy, Math.min(maxCy, rawCy));
      const rect = { x: cx - halfW, y: cy - halfH, w: halfW * 2, h: halfH * 2 };

      let rawPeerOverlap = 0;
      let paddedPeerOverlap = 0;
      for (const other of placedRects) {
        const rawA = computeRectIntersectionArea(rect, other, 0);
        if (rawA > 0) rawPeerOverlap += rawA;
        const padA = computeRectIntersectionArea(rect, other, 5);
        if (padA > 0) paddedPeerOverlap += padA;
      }

      let hudOverlap = 0;
      for (const hud of reservedRects) {
        const ha = computeRectIntersectionArea(rect, hud, 4);
        if (ha > 0) hudOverlap += ha;
      }

      const clampPenalty = Math.hypot(cx - rawCx, cy - rawCy) * 2.2;
      const distFromTarget = Math.hypot(cx - tx, cy - ty);
      const outwardBonus =
        outwardDeg !== null ? angleDiff(deg, outwardDeg) * 0.32 : Math.abs(deg) * 0.22;
      const upwardPref = isFocused ? Math.abs(deg) * 0.65 : Math.abs(deg) * 0.14;
      // Slight penalty for pointing straight down unless needed
      const downPenalty = Math.abs(deg) > 135 ? 36 : 0;

      const score =
        hudOverlap * 240 +
        rawPeerOverlap * 130 +
        paddedPeerOverlap * 16 +
        ringIdx * 34 +
        distFromTarget * 0.22 +
        clampPenalty +
        outwardBonus +
        upwardPref +
        downPenalty;

      if (!best || score < best.score) {
        best = {
          cx,
          cy,
          rect,
          angleDeg: deg,
          score,
          rawOverlap: rawPeerOverlap + hudOverlap
        };
      }
      // Fast exit if first ring finds an ideal zero-overlap spot
      if (ringIdx === 0 && rawPeerOverlap === 0 && paddedPeerOverlap === 0 && hudOverlap === 0 && clampPenalty < 1 && ai <= 1) {
        break;
      }
    }
    if (best && best.rawOverlap === 0 && ringIdx === 0 && best.score < 85) {
      break;
    }
  }

  const chosen = best || {
    cx: Math.max(minCx, Math.min(maxCx, tx)),
    cy: Math.max(minCy, Math.min(maxCy, highestTopY - halfH - 22)),
    angleDeg: 0,
    rawOverlap: 0
  };
  const finalRect = chosen.rect || {
    x: chosen.cx - halfW,
    y: chosen.cy - halfH,
    w: halfW * 2,
    h: halfH * 2
  };
  const edgePt = computeRectEdgeExitPoint(chosen.cx, chosen.cy, halfW, halfH, tx, ty);

  return {
    cx: chosen.cx,
    cy: chosen.cy,
    x: finalRect.x,
    y: finalRect.y,
    w: finalRect.w,
    h: finalRect.h,
    rect: finalRect,
    fromX: edgePt.fromX,
    fromY: edgePt.fromY,
    toX: tx,
    toY: ty,
    angleDeg: chosen.angleDeg,
    hasOverlap: chosen.rawOverlap > 0
  };
}

function computeConvexHull2D(points) {
  if (!Array.isArray(points) || points.length < 3) return [];
  const sorted = [...points]
    .filter((p) => p && Number.isFinite(p.x) && Number.isFinite(p.y))
    .sort((a, b) => a.x - b.x || a.y - b.y);
  if (sorted.length < 3) return sorted;

  const cross = (o, a, b) => (a.x - o.x) * (b.y - o.y) - (a.y - o.y) * (b.x - o.x);
  const lower = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 0) {
      lower.pop();
    }
    lower.push(p);
  }
  const upper = [];
  for (let i = sorted.length - 1; i >= 0; i -= 1) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 0) {
      upper.pop();
    }
    upper.push(p);
  }
  lower.pop();
  upper.pop();
  return [...lower, ...upper];
}

function pointInConvexPolygon(pt, hull) {
  if (!pt || !Array.isArray(hull) || hull.length < 3) return false;
  let hasPos = false;
  let hasNeg = false;
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const c = (b.x - a.x) * (pt.y - a.y) - (b.y - a.y) * (pt.x - a.x);
    if (c > 1e-4) hasPos = true;
    else if (c < -1e-4) hasNeg = true;
    if (hasPos && hasNeg) return false;
  }
  return true;
}

function intersectSegments2D(p1, p2, p3, p4) {
  const dx1 = p2.x - p1.x;
  const dy1 = p2.y - p1.y;
  const dx2 = p4.x - p3.x;
  const dy2 = p4.y - p3.y;
  const denom = dx1 * dy2 - dy1 * dx2;
  if (Math.abs(denom) < 1e-7) return null;
  const t = ((p3.x - p1.x) * dy2 - (p3.y - p1.y) * dx2) / denom;
  const u = ((p3.x - p1.x) * dy1 - (p3.y - p1.y) * dx1) / denom;
  if (t >= -1e-4 && t <= 1 + 1e-4 && u >= -1e-4 && u <= 1 + 1e-4) {
    const ct = Math.max(0, Math.min(1, t));
    return {
      x: p1.x + ct * dx1,
      y: p1.y + ct * dy1,
      t: ct
    };
  }
  return null;
}

/**
 * Builds screen-space convex hull & axis bounds for a projected 3D land prism
 * (`{ bottom, top }`) or 2D parcel polygon (`[{ x, y }, ...]` or `[[x, y], ...]`).
 */
export function buildProjectedLandBox(geomOrPoints) {
  if (!geomOrPoints) return null;
  const rawPts = [];
  const pushPt = (pt) => {
    if (!pt) return;
    if (Array.isArray(pt) && pt.length >= 2) {
      const x = Number(pt[0]);
      const y = Number(pt[1]);
      if (Number.isFinite(x) && Number.isFinite(y)) rawPts.push({ x, y });
      return;
    }
    const x = Number(pt.x);
    const y = Number(pt.y);
    if (Number.isFinite(x) && Number.isFinite(y) && pt.visible !== false) {
      rawPts.push({ x, y });
    }
  };

  if (Array.isArray(geomOrPoints)) {
    for (const p of geomOrPoints) pushPt(p);
  } else {
    if (Array.isArray(geomOrPoints.bottom)) {
      for (const p of geomOrPoints.bottom) pushPt(p);
    }
    if (Array.isArray(geomOrPoints.top)) {
      for (const p of geomOrPoints.top) pushPt(p);
    }
  }

  if (rawPts.length < 3) return null;
  const hull = computeConvexHull2D(rawPts);
  if (hull.length < 3) return null;

  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  for (const p of hull) {
    if (p.x < minX) minX = p.x;
    if (p.x > maxX) maxX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.y > maxY) maxY = p.y;
  }
  if (!Number.isFinite(minX) || maxX <= minX || maxY <= minY) return null;

  return {
    hull,
    minX,
    maxX,
    minY,
    maxY,
    width: maxX - minX,
    height: maxY - minY,
    centerX: (minX + maxX) / 2,
    centerY: (minY + maxY) / 2
  };
}

/**
 * Returns the exact outermost `[leftX, rightX]` horizontal span of a projected land box's
 * convex hull across the vertical band `[yTop, yBottom]`, so tags hugging the tilted 3D
 * prism stay tightly outside without ever overlapping a corner or edge.
 */
export function getHorizontalSpanForBand(landBox, yTop, yBottom) {
  if (!landBox || !Array.isArray(landBox.hull) || landBox.hull.length < 3) {
    return null;
  }
  const top = Math.min(yTop, yBottom);
  const bot = Math.max(yTop, yBottom);
  const mid = (top + bot) / 2;
  const hull = landBox.hull;
  const xs = [];

  for (const v of hull) {
    if (v.y >= top - 0.5 && v.y <= bot + 0.5) {
      xs.push(v.x);
    }
  }

  const sampleYs = [top, mid, bot];
  for (let i = 0; i < hull.length; i += 1) {
    const a = hull[i];
    const b = hull[(i + 1) % hull.length];
    const dy = b.y - a.y;
    if (Math.abs(dy) < 1e-6) {
      if (a.y >= top - 0.5 && a.y <= bot + 0.5) {
        xs.push(a.x, b.x);
      }
      continue;
    }
    for (const sy of sampleYs) {
      const t = (sy - a.y) / dy;
      if (t >= -1e-4 && t <= 1 + 1e-4) {
        const ct = Math.max(0, Math.min(1, t));
        xs.push(a.x + ct * (b.x - a.x));
      }
    }
  }

  if (xs.length === 0) {
    return { leftX: landBox.minX, rightX: landBox.maxX };
  }
  return {
    leftX: Math.min(...xs),
    rightX: Math.max(...xs)
  };
}

/**
 * Finds the exact screen coordinate where a polyline `fromPt -> elbowPt -> targetPt`
 * first enters a projected land box's outer convex hull.
 * Returns `{ x, y, segment: 'stub' | 'main', t, fromInside }` or `null`.
 */
export function findBoxEntryPoint(landBox, fromPt, elbowPt, targetPt) {
  if (!landBox || !Array.isArray(landBox.hull) || landBox.hull.length < 3) return null;
  if (!fromPt || !targetPt) return null;

  const hull = landBox.hull;
  const fromInside = pointInConvexPolygon(fromPt, hull);
  if (fromInside) {
    return { x: fromPt.x, y: fromPt.y, segment: 'inside', t: 0, fromInside: true };
  }

  const findFirstHit = (a, b) => {
    if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 1e-3) return null;
    let best = null;
    for (let i = 0; i < hull.length; i += 1) {
      const hit = intersectSegments2D(a, b, hull[i], hull[(i + 1) % hull.length]);
      if (!hit || hit.t <= 0.002 || hit.t >= 0.998) continue;
      if (!best || hit.t < best.t) best = hit;
    }
    return best;
  };

  if (elbowPt && Math.hypot(elbowPt.x - fromPt.x, elbowPt.y - fromPt.y) >= 1) {
    const stubHit = findFirstHit(fromPt, elbowPt);
    if (stubHit) {
      return {
        x: Math.round(stubHit.x * 10) / 10,
        y: Math.round(stubHit.y * 10) / 10,
        segment: 'stub',
        t: stubHit.t,
        fromInside: false
      };
    }
    const mainHit = findFirstHit(elbowPt, targetPt);
    if (mainHit) {
      return {
        x: Math.round(mainHit.x * 10) / 10,
        y: Math.round(mainHit.y * 10) / 10,
        segment: 'main',
        t: mainHit.t,
        fromInside: false
      };
    }
  } else {
    const directHit = findFirstHit(fromPt, targetPt);
    if (directHit) {
      return {
        x: Math.round(directHit.x * 10) / 10,
        y: Math.round(directHit.y * 10) / 10,
        segment: 'main',
        t: directHit.t,
        fromInside: false
      };
    }
  }
  return null;
}

/**
 * Generalizes `findBoxEntryPoint` across an arbitrary routed multi-point polyline,
 * splitting it cleanly into `outsidePoints` (crisp exterior) and `insidePoints` (faded interior).
 */
export function findPolylineBoxEntry(landBox, points) {
  if (!landBox || !Array.isArray(landBox.hull) || landBox.hull.length < 3) return null;
  if (!Array.isArray(points) || points.length < 2) return null;
  const hull = landBox.hull;
  const firstPt = points[0];
  if (pointInConvexPolygon(firstPt, hull)) {
    return {
      x: firstPt.x,
      y: firstPt.y,
      segment: 'inside',
      segIndex: 0,
      t: 0,
      fromInside: true,
      outsidePoints: [],
      insidePoints: points
    };
  }
  for (let s = 0; s < points.length - 1; s += 1) {
    const a = points[s];
    const b = points[s + 1];
    if (!a || !b || Math.hypot(b.x - a.x, b.y - a.y) < 1e-3) continue;
    let best = null;
    for (let i = 0; i < hull.length; i += 1) {
      const hit = intersectSegments2D(a, b, hull[i], hull[(i + 1) % hull.length]);
      if (!hit || hit.t <= 0.002 || hit.t >= 0.998) continue;
      if (!best || hit.t < best.t) best = hit;
    }
    if (best) {
      const entry = {
        x: Math.round(best.x * 10) / 10,
        y: Math.round(best.y * 10) / 10
      };
      return {
        x: entry.x,
        y: entry.y,
        segment: s === 0 && points.length >= 3 ? 'stub' : 'main',
        segIndex: s,
        t: best.t,
        fromInside: false,
        outsidePoints: dedupePolylinePoints([...points.slice(0, s + 1), entry]),
        insidePoints: dedupePolylinePoints([entry, ...points.slice(s + 1)])
      };
    }
  }
  return null;
}

function rectOverlapArea(a, b, pad = 0) {
  const ox = Math.max(0, Math.min(a.x + a.w + pad, b.x + b.w) - Math.max(a.x - pad, b.x));
  const oy = Math.max(0, Math.min(a.y + a.h + pad, b.y + b.h) - Math.max(a.y - pad, b.y));
  return ox * oy;
}

/**
 * Computes outside-the-box placement + closest-side box-entry leader geometry for a
 * floating artwork tag on the desktop 3D world map (`MapView3D.jsx`), avoiding overlap
 * with the parent land box, sibling land boxes, and already-placed labels.
 */
export function planOutsideBoxArtworkTag({
  targetPt,
  elWidth = 124,
  elHeight = 28,
  viewportWidth = 900,
  viewportHeight = 600,
  parentBox = null,
  placedOverlayRects = [],
  avoidBoxRects = [],
  boxGapPx = 18,
  marginPx = 10
}) {
  const w = viewportWidth;
  const h = viewportHeight;
  const minCx = Math.min(w / 2, elWidth / 2 + marginPx);
  const maxCx = Math.max(w / 2, w - elWidth / 2 - marginPx);
  const minBy = elHeight + 12;
  const maxBy = Math.max(minBy, h - 14);
  const clampCx = (v) => Math.max(minCx, Math.min(maxCx, v));
  const clampBy = (v) => Math.max(minBy, Math.min(maxBy, v));

  const candidates = [];
  const stepY = elHeight + 8;

  if (parentBox) {
    const targetSpan = getHorizontalSpanForBand(
      parentBox,
      targetPt.y - elHeight / 2,
      targetPt.y + elHeight / 2
    ) || { leftX: parentBox.minX, rightX: parentBox.maxX };
    const distLeft = Math.max(0, targetPt.x - targetSpan.leftX);
    const distRight = Math.max(0, targetSpan.rightX - targetPt.x);
    const primarySide = distLeft <= distRight ? 'left' : 'right';
    const secondarySide = primarySide === 'left' ? 'right' : 'left';

    const pushSideCandidates = (side, yOffsets) => {
      for (const dy of yOffsets) {
        const by = clampBy(targetPt.y + elHeight / 2 + dy);
        const span = getHorizontalSpanForBand(parentBox, by - elHeight, by) || targetSpan;
        const rawCx =
          side === 'left'
            ? span.leftX - boxGapPx - elWidth / 2
            : span.rightX + boxGapPx + elWidth / 2;
        candidates.push({
          cx: clampCx(rawCx),
          by,
          side,
          edgeShift: Math.abs(clampCx(rawCx) - rawCx)
        });
      }
    };

    pushSideCandidates(primarySide, [0, -stepY, stepY, -stepY * 2, stepY * 2]);
    pushSideCandidates(secondarySide, [0, -stepY, stepY, -stepY * 2]);
    // Above / below box fallback if both horizontal margins are completely full
    candidates.push(
      { cx: clampCx(targetPt.x), by: clampBy(parentBox.minY - boxGapPx), side: 'top', edgeShift: 0 },
      { cx: clampCx(targetPt.x), by: clampBy(parentBox.maxY + boxGapPx + elHeight), side: 'bottom', edgeShift: 0 }
    );
  } else {
    const baseCx = clampCx(targetPt.x);
    const baseBy = clampBy(targetPt.y - 18);
    const stepX = Math.max(elWidth * 0.92 + 14, 128);
    candidates.push(
      { cx: baseCx, by: baseBy, side: 'top', edgeShift: 0 },
      { cx: baseCx, by: clampBy(baseBy - stepY), side: 'top', edgeShift: 0 },
      { cx: clampCx(baseCx + stepX), by: baseBy, side: 'right', edgeShift: 0 },
      { cx: clampCx(baseCx - stepX), by: baseBy, side: 'left', edgeShift: 0 },
      { cx: baseCx, by: clampBy(targetPt.y + elHeight + 18), side: 'bottom', edgeShift: 0 }
    );
  }

  let chosen = candidates[0];
  let bestScore = Infinity;
  const parentRect = parentBox
    ? { x: parentBox.minX, y: parentBox.minY, w: parentBox.width, h: parentBox.height }
    : null;

  for (let i = 0; i < candidates.length; i += 1) {
    const cand = candidates[i];
    const rect = { x: cand.cx - elWidth / 2, y: cand.by - elHeight, w: elWidth, h: elHeight };
    let labelOverlap = 0;
    for (const r of placedOverlayRects || []) {
      labelOverlap += rectOverlapArea(rect, r, 5);
    }
    let boxOverlap = 0;
    if (parentRect) {
      boxOverlap += rectOverlapArea(rect, parentRect, 4) * 3;
    }
    for (const br of avoidBoxRects || []) {
      boxOverlap += rectOverlapArea(rect, br, 2);
    }
    // Prefer zero label overlap AND zero land-box overlap; small tie-break preserves closest side & vertical alignment
    const score = labelOverlap * 20 + boxOverlap * 4 + (cand.edgeShift || 0) * 6 + i * 18;
    if (score < bestScore) {
      bestScore = score;
      chosen = cand;
    }
    if (labelOverlap === 0 && boxOverlap === 0 && (cand.edgeShift || 0) < 1) {
      chosen = cand;
      break;
    }
  }

  const stub = Math.min(10, Math.max(6, Math.round(boxGapPx * 0.45)));
  let fromX;
  let fromY;
  let elbowX;
  let elbowY;
  if (chosen.side === 'left') {
    fromX = chosen.cx + elWidth / 2;
    fromY = chosen.by - elHeight / 2;
    elbowX = fromX + stub;
    elbowY = fromY;
  } else if (chosen.side === 'right') {
    fromX = chosen.cx - elWidth / 2;
    fromY = chosen.by - elHeight / 2;
    elbowX = fromX - stub;
    elbowY = fromY;
  } else {
    fromX = chosen.cx;
    fromY = chosen.by < targetPt.y ? chosen.by : chosen.by - elHeight;
    elbowX = fromX;
    elbowY = fromY;
  }

  const boxEntry = parentBox
    ? findBoxEntryPoint(
        parentBox,
        { x: fromX, y: fromY },
        { x: elbowX, y: elbowY },
        { x: targetPt.x, y: targetPt.y }
      )
    : null;

  return {
    cx: chosen.cx,
    by: chosen.by,
    side: chosen.side,
    rect: { x: chosen.cx - elWidth / 2, y: chosen.by - elHeight, w: elWidth, h: elHeight },
    fromX: Math.round(fromX),
    fromY: Math.round(fromY),
    elbowX: Math.round(elbowX),
    elbowY: Math.round(elbowY),
    targetX: Math.round(targetPt.x),
    targetY: Math.round(targetPt.y),
    boxEntry,
    fadeInsideBox: Boolean(parentBox)
  };
}

/**
 * Computes balanced, non-overlapping Left & Right side callout label positions
 * with sleek elbow pointer coordinates aimed directly at each 3D artwork on a plot,
 * along with each sculpture's direct shareable link URL.
 *
 * When `landBox` + `dockOutsideBox` are supplied (Desktop map views), each tag sits
 * slightly outside the closest side of the projected land box and computes the exact
 * `boxEntry` point where its leader line crosses the box edge so the interior fades cleanly.
 */
function computeFreeVerticalIntervals({
  x,
  w,
  h,
  minTop,
  maxTop,
  blockers = [],
  pad = 6
}) {
  if (maxTop < minTop) return [];
  if (!Array.isArray(blockers) || blockers.length === 0) {
    return [[minTop, maxTop]];
  }
  const forbidden = [];
  for (const b of blockers) {
    if (!b || !(b.w > 0) || !(b.h > 0)) continue;
    // Only blockers whose X span overlaps [x, x + w] (with pad) constrain Y
    if (x + w + pad <= b.x || b.x + b.w + pad <= x) continue;
    const lo = b.y - pad - h;
    const hi = b.y + b.h + pad;
    if (hi <= minTop || lo >= maxTop) continue;
    forbidden.push([lo, hi]);
  }
  if (forbidden.length === 0) {
    return [[minTop, maxTop]];
  }

  forbidden.sort((a, b) => a[0] - b[0]);
  const merged = [forbidden[0]];
  for (let i = 1; i < forbidden.length; i += 1) {
    const cur = forbidden[i];
    const prev = merged[merged.length - 1];
    if (cur[0] <= prev[1]) {
      prev[1] = Math.max(prev[1], cur[1]);
    } else {
      merged.push(cur);
    }
  }

  const free = [];
  let cursor = minTop;
  for (const [lo, hi] of merged) {
    if (lo >= cursor) {
      free.push([cursor, Math.min(maxTop, lo)]);
    }
    if (hi > cursor) {
      cursor = hi;
    }
  }
  if (cursor <= maxTop) {
    free.push([cursor, maxTop]);
  }
  return free.filter(([a, b]) => b >= a);
}

function findCollisionFreeVerticalY({
  idealY,
  x,
  w,
  h,
  minTop,
  maxTop,
  blockers = [],
  gapPx = 6,
  strict = false
}) {
  const clampedIdeal = Math.max(minTop, Math.min(maxTop, idealY));
  if (!Array.isArray(blockers) || blockers.length === 0) return clampedIdeal;

  const tryWithPad = (pad) => {
    const free = computeFreeVerticalIntervals({
      x,
      w,
      h,
      minTop,
      maxTop,
      blockers,
      pad
    });
    if (free.length === 0) return null;

    let bestY = null;
    let bestDist = Infinity;
    for (const [a, b] of free) {
      if (b < a) continue;
      const cand = Math.max(a, Math.min(b, clampedIdeal));
      const dist = Math.abs(cand - clampedIdeal);
      // Slight tie-break favoring pushing downward below top blockers instead of jumping above
      const tieBias = cand >= clampedIdeal ? 0 : 0.25;
      if (dist + tieBias < bestDist) {
        bestDist = dist + tieBias;
        bestY = cand;
      }
    }
    return bestY;
  };

  for (const pad of [gapPx, Math.min(2, gapPx), 0]) {
    const found = tryWithPad(pad);
    if (found !== null) return found;
  }
  return strict ? null : clampedIdeal;
}

function countIntervalCapacity(intervals, step) {
  let total = 0;
  for (const [a, b] of intervals) {
    if (b < a) continue;
    total += Math.floor((b - a) / step) + 1;
  }
  return total;
}

function packSlotsFromBottom(intervals, count, step) {
  if (count <= 0 || !intervals.length) return [];
  const ys = [];
  for (let idx = intervals.length - 1; idx >= 0 && ys.length < count; idx -= 1) {
    const [a, b] = intervals[idx];
    let cur = b;
    while (cur >= a - 1e-4 && ys.length < count) {
      ys.push(Math.max(a, cur));
      cur -= step;
    }
  }
  ys.reverse();
  return ys;
}

function packSlotsFromTop(intervals, count, step) {
  if (count <= 0 || !intervals.length) return [];
  const ys = [];
  for (let idx = 0; idx < intervals.length && ys.length < count; idx += 1) {
    const [a, b] = intervals[idx];
    let cur = a;
    while (cur <= b + 1e-4 && ys.length < count) {
      ys.push(Math.min(b, cur));
      cur += step;
    }
  }
  return ys;
}

export function computeSideArtworkCallouts({
  sculptures = [],
  volume = null,
  viewportWidth = 400,
  viewportHeight = 300,
  projectScreenPt = null,
  projectObjectBounds = null,
  getSculptureTransform = null,
  getExtraChromePx = null,
  measureText = null,
  selectedSculptureId = '',
  topInsetPx = 62,
  bottomInsetPx = 46,
  marginPx = 10,
  labelHeight: callerLabelHeight = null,
  gapPx = 6,
  landBox = null,
  dockOutsideBox = false,
  boxGapPx = 20,
  avoidRects = [],
  avoidObjects = true,
  hasPendingQuickActions = false,
  hideShareButtons = false,
  centerPendingPreviews = true
} = {}) {
  const visible = (sculptures || []).filter((sc) => sc && !sc.hidden && sc.id);
  if (visible.length === 0 || viewportWidth <= 0 || viewportHeight <= 0) return [];

  const isNarrow = viewportWidth < 520;
  const sizing = resolveArtworkCalloutSizing({
    objectCount: visible.length,
    viewportWidth
  });
  const previewSizing = resolveArtworkCalloutSizing({
    objectCount: visible.length,
    viewportWidth,
    isPendingPreview: true
  });
  const labelHeight =
    callerLabelHeight !== null &&
    callerLabelHeight !== undefined &&
    Number.isFinite(Number(callerLabelHeight)) &&
    Number(callerLabelHeight) > 0
      ? sizing.isLarge
        ? Math.max(Number(callerLabelHeight), sizing.labelHeight)
        : Math.min(Number(callerLabelHeight), sizing.labelHeight)
      : sizing.labelHeight;
  const previewLabelHeight = Math.max(previewSizing.labelHeight, labelHeight + 6);
  const getItemSizing = (item) => (item?.isPendingPreview ? previewSizing : sizing);
  const minTextFloorPx = sizing.isLarge
    ? isNarrow
      ? 48
      : 64
    : isNarrow
      ? 36
      : 48;
  const elbowStub = isNarrow ? 8 : dockOutsideBox && landBox ? Math.max(8, Math.round(boxGapPx * 0.45)) : 16;
  const getItemChromePx = (item) => {
    const itemSizing = getItemSizing(item);
    const previewPad = item?.isPendingPreview ? itemSizing.previewBadgePx || 82 : 0;
    // Non-pending models include Details (👀) + optional Share Link (🔗) + Open (↗);
    // pending previews include Open Preview (👁️), plus Approve (✅) + Reject (❌) when quick actions are enabled.
    const builtInActionCount = item?.isPendingPreview
      ? hasPendingQuickActions
        ? 3
        : 1
      : hideShareButtons
        ? 2
        : 3;
    const baseChromePx =
      itemSizing.textPadX + itemSizing.borderChromePx + builtInActionCount * itemSizing.actionBtnPx;
    const extraChrome =
      !item?.isPendingPreview && typeof getExtraChromePx === 'function'
        ? Math.max(0, Number(getExtraChromePx(item?.sculpture, item)) || 0)
        : 0;
    return baseChromePx + previewPad + extraChrome;
  };
  const computeCalloutMetrics = (item, maxAllowed, hardCap) => {
    const itemSizing = getItemSizing(item);
    const titleStr = String(item?.title || '');
    const chromePx = getItemChromePx(item);
    const fullTitlePx = estimateCalloutTextWidthPx(titleStr, itemSizing.fontSizePx, measureText);
    const itemMinFloor = item?.isPendingPreview ? (isNarrow ? 64 : 84) : minTextFloorPx;
    // Fit snugly to actual title text; if clamping is required, preserve >= 50% of title text
    const minVisibleTitlePx = Math.min(
      fullTitlePx,
      Math.max(Math.ceil(fullTitlePx * 0.5), Math.min(fullTitlePx, itemMinFloor))
    );
    const minNeededWidth = minVisibleTitlePx + chromePx;
    const desiredWidth = fullTitlePx + chromePx;
    const effectiveMax = Math.min(hardCap, Math.max(maxAllowed, minNeededWidth));
    const width = Math.max(
      Math.min(minNeededWidth, effectiveMax),
      Math.min(effectiveMax, desiredWidth)
    );
    const availTitlePx = Math.max(0, width - chromePx);
    const titleOverflowPx = Math.max(0, fullTitlePx - availTitlePx);
    const visibleTitleRatio =
      fullTitlePx > 0 ? Math.min(1, Math.round((availTitlePx / fullTitlePx) * 1000) / 1000) : 1;
    return { width, chromePx, fullTitlePx, availTitlePx, titleOverflowPx, visibleTitleRatio };
  };

  const baseAlt = Number(volume?.baseAltitudeM || 0);
  const volH = Number(volume?.heightMeters || 0);
  const volLat = Number(volume?.centerLat);
  const volLng = Number(volume?.centerLng);
  const volRotDeg = Number(volume?.rotationDeg || 0);

  const projected = visible.map((sc, idx) => {
    const liveTransform =
      typeof getSculptureTransform === 'function' ? getSculptureTransform(sc.id) : null;

    let lat;
    let lng;
    let targetAlt;
    if (liveTransform && Number.isFinite(Number(liveTransform.lat)) && Number.isFinite(Number(liveTransform.lng))) {
      if (Number.isFinite(Number(liveTransform.worldLat)) && Number.isFinite(Number(liveTransform.worldLng))) {
        lat = Number(liveTransform.worldLat);
        lng = Number(liveTransform.worldLng);
      } else {
        const wPos = parcelLocalOffsetToWorldLatLng(
          Number(liveTransform.lat),
          Number(liveTransform.lng),
          Number(liveTransform.anchorDx || 0),
          Number(liveTransform.anchorDz || 0),
          Number(liveTransform.parcelRotationDeg ?? volRotDeg)
        );
        lat = wPos.lat;
        lng = wPos.lng;
      }
      const renderedH = Math.max(0.1, Number(liveTransform.renderedSize?.y || 1));
      targetAlt = Number(liveTransform.altitudeMeters || 0) + renderedH * 0.5;
    } else {
      const rawLat = Number(sc.lat);
      const rawLng = Number(sc.lng);
      const dxM = Number(sc.anchorOffset?.dx || 0);
      const dyM = Math.max(0, Number(sc.anchorOffset?.dy || 0));
      const dzM = Number(sc.anchorOffset?.dz || 0);
      const wPos = parcelLocalOffsetToWorldLatLng(
        Number.isFinite(rawLat) ? rawLat : volLat,
        Number.isFinite(rawLng) ? rawLng : volLng,
        dxM,
        dzM,
        volRotDeg
      );
      lat = wPos.lat;
      lng = wPos.lng;

      // Aim pointer squarely at the true un-autoscaled vertical center of the 3D sculpture
      const userScale = extractSculptureScale(sc);
      const baseDims = extractSculptureBaseDimensions(sc);
      const renderedH = Math.max(0.1, baseDims.height * userScale);
      const isObjectFitted =
        volH > renderedH &&
        volH <= renderedH * 1.45 &&
        Math.abs(userScale - 1) <= 1e-4 &&
        dyM === 0;
      const baseLift = isObjectFitted ? baseAlt + (volH - renderedH) / 2 : baseAlt + dyM;
      targetAlt = baseLift + renderedH * 0.5;
    }

    let pt = null;
    if (typeof projectScreenPt === 'function' && Number.isFinite(lat) && Number.isFinite(lng)) {
      pt = projectScreenPt(lng, lat, targetAlt, sc, idx, visible.length);
    }
    const targetX =
      pt && Number.isFinite(pt.x) ? pt.x : viewportWidth * 0.5 + (idx % 2 === 0 ? -12 : 12);
    const targetY =
      pt && Number.isFinite(pt.y)
        ? pt.y
        : viewportHeight * 0.52 + (idx - (visible.length - 1) / 2) * 14;

    const isOffScreen = Boolean(
      pt &&
        (pt.visible === false ||
          !Number.isFinite(pt.x) ||
          !Number.isFinite(pt.y) ||
          pt.x < 8 ||
          pt.x > viewportWidth - 8 ||
          pt.y < 8 ||
          pt.y > viewportHeight - 8)
    );

    const isPendingPreview = Boolean(sc.isPendingPreview);
    const baseSub =
      sc.modelType === 'custom-3d'
        ? `${String(sc.customModel?.format || '3D').toUpperCase()} 3D`
        : `${Number(sc.voxelCount || sc.voxels?.length || 0)} blocks`;
    const subtitle = isPendingPreview ? `Preview · Needs Approval` : baseSub;
    const sculptureUrl = isPendingPreview
      ? ''
      : buildSculptureShareUrl(sc.id) || `?sculpture=${encodeURIComponent(String(sc.id))}`;
    const shareUrl = isPendingPreview
      ? ''
      : buildSculptureOgShareUrl({ sculptureId: sc.id }) || sculptureUrl;

    const itemSizing = isPendingPreview ? previewSizing : sizing;
    const baseItem = {
      sculpture: sc,
      sculptureId: String(sc.id),
      isPendingPreview,
      pendingRequestId: sc.pendingRequestId || '',
      title: String(sc.title || '3D Artwork'),
      subtitle,
      sculptureUrl,
      shareUrl,
      sizeTier: itemSizing.sizeTier,
      fontSizePx: itemSizing.fontSizePx,
      lat,
      lng,
      alt: targetAlt,
      isOffScreen,
      targetX,
      targetY,
      isSelected: Boolean(selectedSculptureId && String(selectedSculptureId) === String(sc.id))
    };

    const minObjW = isNarrow ? 54 : 46;
    const minObjH = isNarrow ? 42 : 36;
    const maxObjW = Math.max(minObjW, viewportWidth * 0.55);
    const maxObjH = Math.max(minObjH, viewportHeight * 0.42);
    let rawBounds = null;
    if (!isOffScreen && typeof projectObjectBounds === 'function') {
      try {
        rawBounds = projectObjectBounds(sc, baseItem);
      } catch {
        rawBounds = null;
      }
    }
    let objectRect = null;
    if (!isOffScreen) {
      if (
        rawBounds &&
        Number.isFinite(Number(rawBounds.x)) &&
        Number.isFinite(Number(rawBounds.y)) &&
        Number(rawBounds.w) > 0 &&
        Number(rawBounds.h) > 0
      ) {
        const cxObj = Number(rawBounds.x) + Number(rawBounds.w) * 0.5;
        const cyObj = Number(rawBounds.y) + Number(rawBounds.h) * 0.5;
        const clampedW = Math.max(minObjW, Math.min(maxObjW, Number(rawBounds.w) + 12));
        const clampedH = Math.max(minObjH, Math.min(maxObjH, Number(rawBounds.h) + 12));
        objectRect = {
          x: cxObj - clampedW * 0.5,
          y: cyObj - clampedH * 0.5,
          w: clampedW,
          h: clampedH
        };
      } else {
        objectRect = {
          x: targetX - minObjW * 0.5,
          y: targetY - minObjH * 0.5,
          w: minObjW,
          h: minObjH
        };
      }
    }

    return {
      ...baseItem,
      objectRect
    };
  });

  const centerItems = centerPendingPreviews
    ? projected.filter((item) => item.isPendingPreview)
    : [];
  const sideProjected = centerPendingPreviews
    ? projected.filter((item) => !item.isPendingPreview)
    : projected;

  const leftItems = [];
  const rightItems = [];

  if (dockOutsideBox && landBox) {
    // Route each artwork tag to the CLOSEST side of the projected land box so lines enter cleanly
    const availH = Math.max(labelHeight, viewportHeight - topInsetPx - bottomInsetPx);
    const maxPerCol = Math.max(1, Math.floor((availH + gapPx) / (labelHeight + gapPx)));
    const scored = sideProjected.map((item) => {
      const span = getHorizontalSpanForBand(landBox, item.targetY - 2, item.targetY + 2) || {
        leftX: landBox.minX,
        rightX: landBox.maxX
      };
      const distLeft = Math.max(0, item.targetX - span.leftX);
      const distRight = Math.max(0, span.rightX - item.targetX);
      return { item, distLeft, distRight, bias: distLeft - distRight };
    });

    for (const entry of scored) {
      if (Math.abs(entry.bias) < 10) {
        if (leftItems.length <= rightItems.length) leftItems.push(entry);
        else rightItems.push(entry);
      } else if (entry.distLeft < entry.distRight) {
        leftItems.push(entry);
      } else {
        rightItems.push(entry);
      }
    }

    // Rebalance only if one column would overflow available viewport height while the other has room
    while (leftItems.length > maxPerCol && rightItems.length < maxPerCol) {
      leftItems.sort((a, b) => b.bias - a.bias); // closest to centerline first
      rightItems.push(leftItems.shift());
    }
    while (rightItems.length > maxPerCol && leftItems.length < maxPerCol) {
      rightItems.sort((a, b) => a.bias - b.bias); // closest to centerline first
      leftItems.push(rightItems.shift());
    }

    const unwrappedLeft = leftItems.map((e) => e.item);
    const unwrappedRight = rightItems.map((e) => e.item);
    leftItems.length = 0;
    rightItems.length = 0;
    leftItems.push(...unwrappedLeft);
    rightItems.push(...unwrappedRight);
  } else {
    // Sort left-to-right by projected X so splitting into left & right columns avoids crossing pointers
    const byX = [...sideProjected].sort((a, b) => a.targetX - b.targetX || a.targetY - b.targetY);
    if (byX.length === 1) {
      if (byX[0].targetX < viewportWidth * 0.45) {
        leftItems.push(byX[0]);
      } else {
        rightItems.push(byX[0]);
      }
    } else {
      const leftCount = Math.floor(byX.length / 2);
      for (let i = 0; i < byX.length; i++) {
        if (i < leftCount) leftItems.push(byX[i]);
        else rightItems.push(byX[i]);
      }
    }
  }

  const hasBothSides = leftItems.length > 0 && rightItems.length > 0;
  const hardHalfCap = hasBothSides
    ? Math.max(64, Math.floor((viewportWidth - marginPx * 2 - 12) / 2))
    : Math.max(88, viewportWidth - marginPx * 2);
  const maxLabelWidth = isNarrow
    ? Math.min(hardHalfCap, hasBothSides ? (sizing.isLarge ? 190 : 168) : sizing.isLarge ? 290 : 236)
    : Math.min(hardHalfCap, hasBothSides ? 350 : 410);

  const normalizedAvoidRects = Array.isArray(avoidRects)
    ? avoidRects.filter(
        (r) =>
          r &&
          Number.isFinite(Number(r.x)) &&
          Number.isFinite(Number(r.y)) &&
          Number(r.w) > 0 &&
          Number(r.h) > 0
      )
    : [];

  const computeCalloutX = (side, itemWidth, yPos) => {
    if (dockOutsideBox && landBox) {
      const bandSpan = getHorizontalSpanForBand(landBox, yPos, yPos + labelHeight) || {
        leftX: landBox.minX,
        rightX: landBox.maxX
      };
      const idealX =
        side === 'left'
          ? bandSpan.leftX - boxGapPx - itemWidth
          : bandSpan.rightX + boxGapPx;
      return Math.max(marginPx, Math.min(viewportWidth - marginPx - itemWidth, idealX));
    }
    return side === 'left' ? marginPx : Math.max(marginPx, viewportWidth - marginPx - itemWidth);
  };

  const objectKeepOutRects = avoidObjects
    ? projected.map((item) => item.objectRect).filter(Boolean)
    : [];
  let objectsBandRect = null;
  if (objectKeepOutRects.length > 0) {
    let bMinX = Infinity;
    let bMaxX = -Infinity;
    let bMinY = Infinity;
    let bMaxY = -Infinity;
    for (const r of objectKeepOutRects) {
      if (r.x < bMinX) bMinX = r.x;
      if (r.x + r.w > bMaxX) bMaxX = r.x + r.w;
      if (r.y < bMinY) bMinY = r.y;
      if (r.y + r.h > bMaxY) bMaxY = r.y + r.h;
    }
    // When a land fills a large share of viewport width (e.g. 80-90% expanded mobile map),
    // extend the objects clear-band across the land's horizontal footprint so labels shift
    // cleanly above or below the objects rather than sitting across the middle of the land.
    if (landBox && landBox.width >= viewportWidth * 0.52) {
      bMinX = Math.min(bMinX, landBox.minX);
      bMaxX = Math.max(bMaxX, landBox.maxX);
    }
    if (Number.isFinite(bMinX) && bMaxX > bMinX && bMaxY > bMinY) {
      objectsBandRect = {
        x: bMinX,
        y: bMinY,
        w: bMaxX - bMinX,
        h: bMaxY - bMinY
      };
    }
  }

  const placedAllRects = [];

  const placeColumn = (items, side) => {
    const sorted = [...items].sort((a, b) => a.targetY - b.targetY);
    const minTop = topInsetPx;
    const maxBottom = Math.max(minTop + labelHeight, viewportHeight - bottomInsetPx);
    const maxTop = Math.max(minTop, maxBottom - labelHeight);
    const step = labelHeight + gapPx;

    const itemMetrics = sorted.map((item) =>
      computeCalloutMetrics(item, maxLabelWidth, hardHalfCap)
    );
    const itemWidths = itemMetrics.map((m) => m.width);
    const colMaxWidth = itemWidths.length > 0 ? Math.max(...itemWidths) : sizing.actionBtnPx * 2 + 40;
    const probeY =
      sorted.length > 0
        ? Math.max(minTop, Math.min(maxTop, sorted[Math.floor(sorted.length / 2)].targetY - labelHeight / 2))
        : minTop;
    const probeX = computeCalloutX(side, colMaxWidth, probeY);
    const columnIntersectsObjects =
      Boolean(avoidObjects && objectsBandRect) &&
      (probeX + colMaxWidth + gapPx > objectsBandRect.x &&
        objectsBandRect.x + objectsBandRect.w + gapPx > probeX);

    const placed = [];

    // When a zoomed-in land's objects share this column's horizontal span, shift labels cleanly
    // UP above the objects and/or DOWN below the objects so users can see through the land unobstructed.
    let usedClearBandPartition = false;
    if (sorted.length > 0 && columnIntersectsObjects && objectsBandRect) {
      const hardBlockersBase = [...normalizedAvoidRects, ...placedAllRects];
      const tier1Intervals = computeFreeVerticalIntervals({
        x: probeX,
        w: colMaxWidth,
        h: labelHeight,
        minTop,
        maxTop,
        blockers: [...hardBlockersBase, objectsBandRect],
        pad: gapPx
      });
      const bandMidY = objectsBandRect.y + objectsBandRect.h * 0.5;
      const aboveIntervals = tier1Intervals.filter(([, b]) => b + labelHeight * 0.5 <= bandMidY);
      const belowIntervals = tier1Intervals.filter(([, b]) => b + labelHeight * 0.5 > bandMidY);
      const capAbove = countIntervalCapacity(aboveIntervals, step);
      const capBelow = countIntervalCapacity(belowIntervals, step);

      if (sorted.length <= capAbove + capBelow) {
        const nearestAboveBottom =
          aboveIntervals.length > 0 ? aboveIntervals[aboveIntervals.length - 1][1] : null;
        const nearestBelowTop = belowIntervals.length > 0 ? belowIntervals[0][0] : null;
        let naturalAboveCount = 0;
        for (const item of sorted) {
          const ideal = item.targetY - labelHeight / 2;
          const distUp =
            nearestAboveBottom !== null ? Math.abs(ideal - nearestAboveBottom) : Infinity;
          const distDown =
            nearestBelowTop !== null ? Math.abs(ideal - nearestBelowTop) : Infinity;
          if (distUp < distDown) naturalAboveCount += 1;
        }
        const minK = Math.max(0, sorted.length - capBelow);
        const maxK = Math.min(capAbove, sorted.length);
        const kAbove = Math.max(minK, Math.min(maxK, naturalAboveCount));
        const kBelow = sorted.length - kAbove;

        const aboveYs = packSlotsFromBottom(aboveIntervals, kAbove, step);
        const belowYs = packSlotsFromTop(belowIntervals, kBelow, step);
        const assignedYs = [...aboveYs, ...belowYs];

        if (assignedYs.length === sorted.length) {
          let allValid = true;
          const candidatePlaced = [];
          for (let i = 0; i < sorted.length; i += 1) {
            const item = sorted[i];
            const itemWidth = itemWidths[i];
            const y = assignedYs[i];
            const x = computeCalloutX(side, itemWidth, y);
            const rect = { x, y, w: itemWidth, h: labelHeight };
            const collidesHard =
              hardBlockersBase.some((b) => rectsOverlap(rect, b, 0)) ||
              candidatePlaced.some((p) =>
                rectsOverlap(rect, { x: p.x, y: p.y, w: p.width, h: labelHeight }, 0)
              );
            if (collidesHard) {
              allValid = false;
              break;
            }
            candidatePlaced.push({
              ...item,
              side,
              x,
              y,
              width: itemWidth,
              titleOverflowPx: itemMetrics[i].titleOverflowPx,
              visibleTitleRatio: itemMetrics[i].visibleTitleRatio
            });
          }
          if (allValid) {
            placed.push(...candidatePlaced);
            usedClearBandPartition = true;
          }
        }
      }
    }

    if (!usedClearBandPartition) {
      // Phase 1: Monotonic or object-clearing vertical placement avoiding HUD / land-label / object blockers
      for (let i = 0; i < sorted.length; i += 1) {
        const item = sorted[i];
        const itemWidth = itemWidths[i];
        const prevFloor = i > 0 ? placed[i - 1].y + labelHeight + gapPx : minTop;
        const desiredY = Math.max(
          columnIntersectsObjects ? minTop : prevFloor,
          Math.min(maxTop, item.targetY - labelHeight / 2)
        );
        let x = computeCalloutX(side, itemWidth, desiredY);
        const hardBlockers = [
          ...normalizedAvoidRects,
          ...placedAllRects,
          ...placed.map((p) => ({ x: p.x, y: p.y, w: p.width, h: labelHeight }))
        ];
        const searchMinTop = columnIntersectsObjects
          ? minTop
          : prevFloor <= maxTop
            ? prevFloor
            : minTop;

        let y = null;
        if (columnIntersectsObjects && objectsBandRect) {
          y = findCollisionFreeVerticalY({
            idealY: desiredY,
            x,
            w: itemWidth,
            h: labelHeight,
            minTop: searchMinTop,
            maxTop,
            blockers: [...hardBlockers, objectsBandRect],
            gapPx,
            strict: true
          });
          if (y === null && objectKeepOutRects.length > 0) {
            y = findCollisionFreeVerticalY({
              idealY: desiredY,
              x,
              w: itemWidth,
              h: labelHeight,
              minTop: searchMinTop,
              maxTop,
              blockers: [...hardBlockers, ...objectKeepOutRects],
              gapPx,
              strict: true
            });
          }
        }
        if (y === null) {
          y = findCollisionFreeVerticalY({
            idealY: desiredY,
            x,
            w: itemWidth,
            h: labelHeight,
            minTop: searchMinTop,
            maxTop,
            blockers: hardBlockers,
            gapPx
          });
        }
        // Re-evaluate X for sloped land box at resolved Y, then verify Y once more if X shifted
        const nextX = computeCalloutX(side, itemWidth, y);
        if (Math.abs(nextX - x) > 1) {
          x = nextX;
          const collidesAfterXShift = hardBlockers.some((b) =>
            rectsOverlap({ x, y, w: itemWidth, h: labelHeight }, b, gapPx)
          );
          if (collidesAfterXShift) {
            y = findCollisionFreeVerticalY({
              idealY: y,
              x,
              w: itemWidth,
              h: labelHeight,
              minTop: searchMinTop,
              maxTop,
              blockers: hardBlockers,
              gapPx
            });
          }
        }
        placed.push({
          ...item,
          side,
          x,
          y,
          width: itemWidth,
          titleOverflowPx: itemMetrics[i].titleOverflowPx,
          visibleTitleRatio: itemMetrics[i].visibleTitleRatio
        });
      }

      // Phase 2: Gentle backward pull-up if bottom overflowed, strictly preserving zero overlap with blockers
      if (placed.length > 0 && !columnIntersectsObjects) {
        const overflow = placed[placed.length - 1].y + labelHeight - maxBottom;
        if (overflow > 0) {
          for (let i = placed.length - 1; i >= 0; i -= 1) {
            const item = placed[i];
            const upperBound =
              i < placed.length - 1 ? placed[i + 1].y - labelHeight - gapPx : maxTop;
            const targetPullY = Math.max(minTop, Math.min(upperBound, item.y - overflow));
            const otherBlockers = [
              ...normalizedAvoidRects,
              ...placedAllRects,
              ...placed
                .filter((_, idx) => idx !== i)
                .map((p) => ({ x: p.x, y: p.y, w: p.width, h: labelHeight }))
            ];
            item.y = findCollisionFreeVerticalY({
              idealY: targetPullY,
              x: item.x,
              w: item.width,
              h: labelHeight,
              minTop,
              maxTop: Math.max(minTop, upperBound),
              blockers: otherBlockers,
              gapPx
            });
            item.x = computeCalloutX(side, item.width, item.y);
          }
        }
      }
    }

    return placed.map((item, idx) => {
      const rx = Math.round(item.x);
      const ry = Math.round(item.y);
      placedAllRects.push({ x: rx, y: ry, w: item.width, h: labelHeight });

      // Default side-edge elbow keeps stacked leader lines cleanly outside the column of pills.
      // Only exit from top/bottom edge when target lies horizontally inside this pill AND no peer
      // pill in the same column sits between the pill and its target (avoiding doubling back over itself).
      const targetInsidePillX = item.targetX > rx + 8 && item.targetX < rx + item.width - 8;
      const pillStrictlyBelow = ry - 6 > item.targetY;
      const pillStrictlyAbove = ry + labelHeight + 6 < item.targetY;
      let hasPeerInBetween = false;
      if (targetInsidePillX && (pillStrictlyBelow || pillStrictlyAbove)) {
        const segMinY = pillStrictlyBelow ? item.targetY : ry + labelHeight;
        const segMaxY = pillStrictlyBelow ? ry : item.targetY;
        for (let j = 0; j < placed.length; j += 1) {
          if (j === idx) continue;
          const peer = placed[j];
          if (
            peer.y + labelHeight > segMinY &&
            peer.y < segMaxY &&
            item.targetX >= peer.x - 4 &&
            item.targetX <= peer.x + peer.width + 4
          ) {
            hasPeerInBetween = true;
            break;
          }
        }
      }

      let fromX;
      let fromY;
      let elbowX;
      let elbowY;
      if (targetInsidePillX && (pillStrictlyBelow || pillStrictlyAbove) && !hasPeerInBetween) {
        fromX = Math.max(rx + 10, Math.min(rx + item.width - 10, item.targetX));
        fromY = pillStrictlyBelow ? ry : ry + labelHeight;
        elbowX = fromX;
        elbowY = fromY;
      } else {
        fromX = side === 'left' ? rx + item.width : rx;
        fromY = ry + labelHeight / 2;
        elbowX = side === 'left' ? fromX + elbowStub : fromX - elbowStub;
        elbowY = fromY;
      }

      const boxEntry = landBox
        ? findBoxEntryPoint(
            landBox,
            { x: fromX, y: fromY },
            { x: elbowX, y: elbowY },
            { x: item.targetX, y: item.targetY }
          )
        : null;

      return {
        ...item,
        x: rx,
        y: ry,
        width: item.width,
        height: labelHeight,
        fromX: Math.round(fromX),
        fromY: Math.round(fromY),
        elbowX: Math.round(elbowX),
        elbowY: Math.round(elbowY),
        targetX: Math.round(item.targetX),
        targetY: Math.round(item.targetY),
        boxEntry,
        fadeInsideBox: Boolean(landBox)
      };
    });
  };

  const placeCenteredPreviews = (items) => {
    if (!items.length) return [];
    const sorted = [...items].sort((a, b) => a.targetY - b.targetY || a.targetX - b.targetX);
    const itemH = previewLabelHeight;
    const minTop = topInsetPx;
    const maxBottom = Math.max(minTop + itemH, viewportHeight - bottomInsetPx);
    const maxTop = Math.max(minTop, maxBottom - itemH);
    const hardCenterCap = Math.max(120, viewportWidth - marginPx * 2);
    const maxCenterWidth = Math.min(hardCenterCap, isNarrow ? 360 : 460);
    const placed = [];

    for (let i = 0; i < sorted.length; i += 1) {
      const item = sorted[i];
      const metrics = computeCalloutMetrics(item, maxCenterWidth, hardCenterCap);
      const itemWidth = metrics.width;
      const x = Math.round(
        Math.max(marginPx, Math.min(viewportWidth - marginPx - itemWidth, (viewportWidth - itemWidth) / 2))
      );
      const hardBlockers = [
        ...normalizedAvoidRects,
        ...placedAllRects,
        ...placed.map((p) => ({ x: p.x, y: p.y, w: p.width, h: itemH }))
      ];
      const prevBottomY = i > 0 ? placed[i - 1].y + itemH + gapPx : null;
      const landBottomY =
        landBox && Number.isFinite(Number(landBox.maxY)) ? Number(landBox.maxY) + 10 : null;
      const objBottomY = objectsBandRect ? objectsBandRect.y + objectsBandRect.h + gapPx + 6 : null;
      const idealBelowY =
        prevBottomY !== null
          ? prevBottomY
          : landBottomY !== null && landBottomY <= maxTop
            ? Math.max(landBottomY, objBottomY ?? landBottomY)
            : objBottomY !== null
              ? objBottomY
              : item.targetY + 28;
      const clampedIdealY = Math.max(minTop, Math.min(maxTop, idealBelowY));

      let y = null;
      // Tier 1: Prefer clear space below (or above) both land cube and objects when room allows
      if (landBox && landBottomY !== null) {
        const landBand = {
          x: landBox.minX,
          y: landBox.minY,
          w: Math.max(1, landBox.maxX - landBox.minX),
          h: Math.max(1, landBox.maxY - landBox.minY)
        };
        const tier1Blockers = objectsBandRect
          ? [...hardBlockers, landBand, objectsBandRect]
          : [...hardBlockers, landBand];
        y = findCollisionFreeVerticalY({
          idealY: clampedIdealY,
          x,
          w: itemWidth,
          h: itemH,
          minTop,
          maxTop,
          blockers: tier1Blockers,
          gapPx,
          strict: true
        });
      }
      // Tier 2: Clear strictly outside interior 3D objects
      if (y === null && avoidObjects && objectsBandRect) {
        y = findCollisionFreeVerticalY({
          idealY: Math.max(minTop, Math.min(maxTop, objBottomY ?? clampedIdealY)),
          x,
          w: itemWidth,
          h: itemH,
          minTop,
          maxTop,
          blockers: [...hardBlockers, objectsBandRect],
          gapPx,
          strict: true
        });
      }
      // Tier 3: Fallback avoiding HUD / land label / sibling pills
      if (y === null) {
        y = findCollisionFreeVerticalY({
          idealY: clampedIdealY,
          x,
          w: itemWidth,
          h: itemH,
          minTop,
          maxTop,
          blockers: hardBlockers,
          gapPx
        });
      }

      const rx = Math.round(x);
      const ry = Math.round(y);
      placed.push({
        ...item,
        side: 'center',
        sizeTier: previewSizing.sizeTier,
        fontSizePx: previewSizing.fontSizePx,
        x: rx,
        y: ry,
        width: itemWidth,
        height: itemH,
        titleOverflowPx: metrics.titleOverflowPx,
        visibleTitleRatio: metrics.visibleTitleRatio
      });
    }

    return placed.map((item) => {
      const rx = item.x;
      const ry = item.y;
      placedAllRects.push({ x: rx, y: ry, w: item.width, h: itemH });

      const pillStrictlyBelow = ry - 4 > item.targetY;
      const pillStrictlyAbove = ry + itemH + 4 < item.targetY;
      let fromX;
      let fromY;
      if (pillStrictlyBelow || pillStrictlyAbove) {
        fromX = Math.max(rx + 14, Math.min(rx + item.width - 14, item.targetX));
        fromY = pillStrictlyBelow ? ry : ry + itemH;
      } else {
        fromX = item.targetX < rx + item.width / 2 ? rx : rx + item.width;
        fromY = ry + itemH / 2;
      }
      const elbowX = fromX;
      const elbowY = fromY;
      const boxEntry = landBox
        ? findBoxEntryPoint(
            landBox,
            { x: fromX, y: fromY },
            { x: elbowX, y: elbowY },
            { x: item.targetX, y: item.targetY }
          )
        : null;

      return {
        ...item,
        fromX: Math.round(fromX),
        fromY: Math.round(fromY),
        elbowX: Math.round(elbowX),
        elbowY: Math.round(elbowY),
        targetX: Math.round(item.targetX),
        targetY: Math.round(item.targetY),
        boxEntry,
        fadeInsideBox: Boolean(landBox)
      };
    });
  };

  const combinedCallouts = [
    ...placeCenteredPreviews(centerItems),
    ...placeColumn(leftItems, 'left'),
    ...placeColumn(rightItems, 'right')
  ];
  if (combinedCallouts.length === 0) return combinedCallouts;

  // Post-placement pass: route every leader polyline strictly clear of ALL floating land labels,
  // HUD reserved rects, and sibling artwork callout pills (never self).
  const pillRects = combinedCallouts.map((c) => ({
    x: c.x,
    y: c.y,
    w: c.width,
    h: c.height || labelHeight
  }));
  return combinedCallouts.map((c, idx) => {
    const obstacles = [...normalizedAvoidRects];
    for (let j = 0; j < pillRects.length; j += 1) {
      if (j !== idx) obstacles.push(pillRects[j]);
    }
    const hasElbow = Math.hypot(c.elbowX - c.fromX, c.elbowY - c.fromY) >= 1;
    const basePts = hasElbow
      ? [
          { x: c.fromX, y: c.fromY },
          { x: c.elbowX, y: c.elbowY },
          { x: c.targetX, y: c.targetY }
        ]
      : [
          { x: c.fromX, y: c.fromY },
          { x: c.targetX, y: c.targetY }
        ];
    const leaderPoints = routeLeaderPolyline(basePts, obstacles, {
      pad: 3,
      clearance: 6,
      viewportWidth,
      viewportHeight
    });
    const nextBoxEntry = landBox ? findPolylineBoxEntry(landBox, leaderPoints) : c.boxEntry;
    return {
      ...c,
      leaderPoints,
      boxEntry: nextBoxEntry
    };
  });
}

function hexToRgbTriplet(hex) {
  const clean = String(hex || '').replace('#', '').trim();
  if (clean.length === 6) {
    const r = parseInt(clean.slice(0, 2), 16);
    const g = parseInt(clean.slice(2, 4), 16);
    const b = parseInt(clean.slice(4, 6), 16);
    if (Number.isFinite(r) && Number.isFinite(g) && Number.isFinite(b)) {
      return `${r}, ${g}, ${b}`;
    }
  }
  return '0, 245, 212';
}

/**
 * Draws a sleek glowing elbow pointer line + anchor dot from an artwork callout tag
 * onto its 3D sculpture. When `boxEntry` / `fadeInsideBox` is active, the segment outside
 * the land box stays crisp up to the closest wall, then smoothly fades as it enters the box
 * so it never visually clashes with the box border or neighboring panel lines.
 */
export function drawArtworkCalloutLeader(ctx, callout) {
  if (!ctx || !callout) return;
  const {
    fromX,
    fromY,
    elbowX,
    elbowY,
    targetX,
    targetY,
    leaderPoints = null,
    excludeRects = null,
    viewportWidth = 0,
    viewportHeight = 0,
    isSelected,
    isPendingPreview,
    isJustApproved = false,
    boxEntry = null,
    fadeInsideBox = false
  } = callout;
  if (
    !Number.isFinite(fromX) ||
    !Number.isFinite(fromY) ||
    !Number.isFinite(targetX) ||
    !Number.isFinite(targetY)
  ) {
    return;
  }

  const emphasized = Boolean(isSelected || isPendingPreview || isJustApproved);
  const color = isPendingPreview
    ? '#ffd166'
    : isJustApproved
      ? '#34f5a8'
      : isSelected
        ? '#ffd166'
        : '#00f5d4';
  const rgb = hexToRgbTriplet(color);
  const dotColor = isPendingPreview
    ? '#fff3c4'
    : isJustApproved
      ? '#d8ffef'
      : isSelected
        ? '#ffffff'
        : '#eafffc';
  const hasElbow =
    Number.isFinite(elbowX) &&
    Number.isFinite(elbowY) &&
    Math.hypot(elbowX - fromX, elbowY - fromY) >= 1;
  const effElbowX = hasElbow ? elbowX : fromX;
  const effElbowY = hasElbow ? elbowY : fromY;

  const drawFadedInteriorSegment = (pts) => {
    if (!pts || pts.length < 2) return;
    const start = pts[0];
    const end = pts[pts.length - 1];
    const startAlpha = emphasized ? 0.74 : 0.56;
    const midAlpha = emphasized ? 0.44 : 0.28;
    const endAlpha = emphasized ? 0.34 : 0.2;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (isPendingPreview) ctx.setLineDash([5, 4]);
    let strokeStyle = `rgba(${rgb}, ${midAlpha})`;
    if (
      typeof ctx.createLinearGradient === 'function' &&
      Math.hypot(end.x - start.x, end.y - start.y) >= 2
    ) {
      const grad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      grad.addColorStop(0, `rgba(${rgb}, ${startAlpha})`);
      grad.addColorStop(0.55, `rgba(${rgb}, ${midAlpha})`);
      grad.addColorStop(1, `rgba(${rgb}, ${endAlpha})`);
      strokeStyle = grad;
    }
    ctx.strokeStyle = strokeStyle;
    ctx.lineWidth = isJustApproved ? 1.65 : emphasized ? 1.45 : 1.05;
    ctx.shadowColor = `rgba(${rgb}, ${isJustApproved ? 0.45 : 0.25})`;
    ctx.shadowBlur = isJustApproved ? 6 : emphasized ? 4 : 2;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };

  const drawCrispOutsideSegment = (pts) => {
    if (!pts || pts.length < 2) return;
    const start = pts[0];
    const end = pts[pts.length - 1];
    const segLen = Math.hypot(end.x - start.x, end.y - start.y);
    if (segLen < 1) return;

    ctx.save();
    ctx.lineJoin = 'round';
    ctx.lineCap = 'round';
    if (isPendingPreview) ctx.setLineDash([5, 4]);

    // Contrast halo outside the box only — fades out right before touching the box border
    let haloStyle = 'rgba(4, 10, 20, 0.72)';
    if (fadeInsideBox && typeof ctx.createLinearGradient === 'function' && segLen >= 4) {
      const hGrad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      hGrad.addColorStop(0, 'rgba(4, 10, 20, 0.75)');
      hGrad.addColorStop(0.75, 'rgba(4, 10, 20, 0.45)');
      hGrad.addColorStop(1, 'rgba(4, 10, 20, 0)');
      haloStyle = hGrad;
    }
    ctx.strokeStyle = haloStyle;
    ctx.lineWidth = isJustApproved ? 3.5 : emphasized ? 3.0 : 2.3;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();

    // Crisp glowing exterior leader stem
    let stemStyle = color;
    if (fadeInsideBox && typeof ctx.createLinearGradient === 'function' && segLen >= 4) {
      const sGrad = ctx.createLinearGradient(start.x, start.y, end.x, end.y);
      sGrad.addColorStop(0, `rgba(${rgb}, 0.98)`);
      sGrad.addColorStop(0.8, `rgba(${rgb}, 0.9)`);
      sGrad.addColorStop(1, `rgba(${rgb}, ${emphasized ? 0.72 : 0.56})`);
      stemStyle = sGrad;
    }
    ctx.strokeStyle = stemStyle;
    ctx.lineWidth = isJustApproved ? 2.0 : emphasized ? 1.7 : 1.2;
    ctx.shadowColor = color;
    ctx.shadowBlur = isJustApproved ? 11 : emphasized ? 8 : 5;
    ctx.beginPath();
    ctx.moveTo(pts[0].x, pts[0].y);
    for (let i = 1; i < pts.length; i += 1) {
      ctx.lineTo(pts[i].x, pts[i].y);
    }
    ctx.stroke();
    ctx.setLineDash([]);
    ctx.restore();
  };

  const rawBasePts =
    Array.isArray(leaderPoints) && leaderPoints.length >= 2
      ? dedupePolylinePoints(leaderPoints)
      : hasElbow
        ? [
            { x: fromX, y: fromY },
            { x: effElbowX, y: effElbowY },
            { x: targetX, y: targetY }
          ]
        : [
            { x: fromX, y: fromY },
            { x: targetX, y: targetY }
          ];
  const hasExcludes = Array.isArray(excludeRects) && excludeRects.length > 0;
  const resolvedPts = hasExcludes
    ? routeLeaderPolyline(rawBasePts, excludeRects, {
        pad: 3,
        clearance: 6,
        viewportWidth,
        viewportHeight
      })
    : rawBasePts;
  const wasReRouted =
    resolvedPts.length !== rawBasePts.length ||
    resolvedPts.some(
      (p, i) =>
        Math.abs(p.x - rawBasePts[i].x) > 0.6 || Math.abs(p.y - rawBasePts[i].y) > 0.6
    );
  const prevArrowPt =
    resolvedPts.length >= 2
      ? resolvedPts[resolvedPts.length - 2]
      : { x: effElbowX, y: effElbowY };

  ctx.save();
  if (hasExcludes) {
    applyLabelCutoutClip(ctx, excludeRects, {
      pad: 2,
      canvasWidth: viewportWidth,
      canvasHeight: viewportHeight
    });
  }
  if (fadeInsideBox) {
    if (
      !wasReRouted &&
      boxEntry &&
      !boxEntry.fromInside &&
      Array.isArray(boxEntry.outsidePoints) &&
      boxEntry.outsidePoints.length >= 2 &&
      Array.isArray(boxEntry.insidePoints) &&
      boxEntry.insidePoints.length >= 2
    ) {
      drawCrispOutsideSegment(boxEntry.outsidePoints);
      drawFadedInteriorSegment(boxEntry.insidePoints);
    } else if (
      !wasReRouted &&
      boxEntry &&
      !boxEntry.fromInside &&
      Number.isFinite(boxEntry.x) &&
      Number.isFinite(boxEntry.y)
    ) {
      const entryPt = { x: boxEntry.x, y: boxEntry.y };
      if (boxEntry.segment === 'stub' && hasElbow) {
        drawCrispOutsideSegment([
          { x: fromX, y: fromY },
          entryPt
        ]);
        drawFadedInteriorSegment([
          entryPt,
          { x: effElbowX, y: effElbowY },
          { x: targetX, y: targetY }
        ]);
      } else {
        const outsidePts = hasElbow
          ? [
              { x: fromX, y: fromY },
              { x: effElbowX, y: effElbowY },
              entryPt
            ]
          : [
              { x: fromX, y: fromY },
              entryPt
            ];
        drawCrispOutsideSegment(outsidePts);
        drawFadedInteriorSegment([entryPt, { x: targetX, y: targetY }]);
      }
    } else {
      // Tag clamped inside or directly on box boundary -> smoothly fade entire stem without harsh halo
      drawFadedInteriorSegment(resolvedPts);
    }
  } else {
    // Legacy solid glowing leader when no land box context is provided
    drawCrispOutsideSegment(resolvedPts);
  }

  // Subtle arrowhead pointing at the artwork center (softened when fading inside box)
  const arrowFromX =
    !wasReRouted &&
    boxEntry &&
    !boxEntry.fromInside &&
    (!Array.isArray(boxEntry.insidePoints) || boxEntry.insidePoints.length <= 2)
      ? boxEntry.x
      : prevArrowPt.x;
  const arrowFromY =
    !wasReRouted &&
    boxEntry &&
    !boxEntry.fromInside &&
    (!Array.isArray(boxEntry.insidePoints) || boxEntry.insidePoints.length <= 2)
      ? boxEntry.y
      : prevArrowPt.y;
  const dx = targetX - arrowFromX;
  const dy = targetY - arrowFromY;
  if (Math.hypot(dx, dy) >= 6) {
    const angle = Math.atan2(dy, dx);
    const headLen = isSelected || isJustApproved ? 6.5 : 5;
    const spread = 0.48;
    ctx.fillStyle = fadeInsideBox
      ? `rgba(${rgb}, ${emphasized ? 0.68 : 0.48})`
      : color;
    ctx.beginPath();
    ctx.moveTo(targetX, targetY);
    ctx.lineTo(
      targetX - headLen * Math.cos(angle - spread),
      targetY - headLen * Math.sin(angle - spread)
    );
    ctx.lineTo(
      targetX - headLen * Math.cos(angle + spread),
      targetY - headLen * Math.sin(angle + spread)
    );
    ctx.closePath();
    ctx.fill();
  }

  // Luminous emerald anchor ring when a model was just approved onto this land
  if (isJustApproved) {
    ctx.save();
    ctx.strokeStyle = `rgba(${rgb}, 0.72)`;
    ctx.lineWidth = 1.6;
    ctx.shadowColor = color;
    ctx.shadowBlur = 10;
    ctx.beginPath();
    ctx.arc(targetX, targetY, 6.2, 0, Math.PI * 2);
    ctx.stroke();
    ctx.restore();
  }

  // Glowing anchor dot right on the 3D artwork
  ctx.fillStyle = dotColor;
  ctx.globalAlpha = fadeInsideBox ? (emphasized ? 0.94 : 0.78) : 1;
  ctx.beginPath();
  ctx.arc(targetX, targetY, isSelected || isJustApproved ? 3.2 : 2.2, 0, Math.PI * 2);
  ctx.fill();
  ctx.restore();
}
