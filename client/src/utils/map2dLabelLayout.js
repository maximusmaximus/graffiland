/**
 * Pure 2D Leaflet map label collision, priority & density planner.
 *
 * Goals:
 * 1. Selected / focused land ALWAYS renders cleanly and stays unobstructed.
 * 2. Remaining visible lands are prioritized in logical proximity/rank order (#1, #2, #3...)
 *    so the closest lands match the numbered list below instead of arbitrary higher ranks piling on top.
 * 3. Every placed label strictly avoids HUD controls (top toolbar, zoom +/- buttons,
 *    bottom-right attribution, bottom-left density pill) and every higher-priority label.
 * 4. Labels that cannot fit cleanly without overlapping — or exceed the viewport readability
 *    budget at the current zoom — are suppressed cleanly while their land polygons stay tappable.
 */

export function rectsIntersect(a, b, pad = 0) {
  if (!a || !b) return false;
  return !(
    a.x + a.w + pad <= b.x ||
    b.x + b.w + pad <= a.x ||
    a.y + a.h + pad <= b.y ||
    b.y + b.h + pad <= a.y
  );
}

/**
 * Computes the readable maximum number of visible 2D land labels for the current viewport & zoom.
 * Zooming in naturally increases the cap as parcels spread apart.
 */
export function resolve2dLabelBudget({
  isCompact = false,
  isFullExpanded = false,
  viewportWidth = 390,
  zoom = 15
} = {}) {
  const z = Number.isFinite(Number(zoom)) ? Number(zoom) : 15;
  const compactSquare = Boolean(isCompact && !isFullExpanded) || viewportWidth <= 480;
  if (compactSquare) {
    if (z >= 18.5) return 12;
    if (z >= 17) return 8;
    if (z >= 15.5) return 6;
    return 5;
  }
  if (z >= 18.5) return 24;
  if (z >= 17) return 16;
  if (z >= 15) return 12;
  return 8;
}

/**
 * Decides whether a 2D sculpture marker should render as a full 26x26 red pin
 * vs a lightweight dot (or parcel-aggregated marker) to prevent pin storms in dense overviews.
 */
export function shouldShowFullSculpturePin({
  isFocusedSingleLand = false,
  isSelectedParcel = false,
  isPendingPreview = false,
  hasParcel = true,
  totalParcels = 1,
  zoom = 15
} = {}) {
  if (isPendingPreview || isFocusedSingleLand || isSelectedParcel || !hasParcel) {
    return true;
  }
  if (Number(totalParcels || 0) <= 3) {
    return true;
  }
  return Number(zoom || 0) >= 17.5;
}

/**
 * Builds fallback HUD exclusion rectangles for 2D Leaflet maps when DOM rects are unavailable.
 */
export function buildDefault2dHudRects({
  viewportWidth = 360,
  viewportHeight = 360,
  isCompact = false
} = {}) {
  const w = Math.max(160, Number(viewportWidth || 360));
  const h = Math.max(160, Number(viewportHeight || 360));
  const rects = [
    // Bottom-right Leaflet attribution bar
    { x: Math.max(0, w - 220), y: Math.max(0, h - 26), w: Math.min(w, 220), h: 26 }
  ];
  if (isCompact) {
    // Top floating controls row (3D, Fit Lands, Pin, Theme, Expand, Info)
    rects.push({ x: 0, y: 0, w, h: 52 });
    // Compact left zoom +/- below top toolbar
    rects.push({ x: 0, y: 50, w: 46, h: 74 });
    // Bottom-left density indicator slot
    rects.push({ x: 0, y: Math.max(0, h - 34), w: Math.min(w * 0.65, 220), h: 34 });
  } else {
    // Desktop top-left Leaflet zoom control
    rects.push({ x: 0, y: 0, w: 50, h: 86 });
    // Desktop bottom-left density indicator slot
    rects.push({ x: 0, y: Math.max(0, h - 34), w: Math.min(w * 0.45, 240), h: 34 });
  }
  return rects;
}

/**
 * Plans non-overlapping, HUD-safe placements for 2D Leaflet land labels.
 *
 * @param {{
 *   items: Array<{
 *     id: string,
 *     rankIndex?: number,
 *     isSelected?: boolean,
 *     anchorX: number,
 *     northY: number,
 *     southY: number,
 *     width: number,
 *     height: number
 *   }>,
 *   viewportWidth: number,
 *   viewportHeight: number,
 *   reservedRects?: Array<{ x: number, y: number, w: number, h: number }>,
 *   isCompact?: boolean,
 *   isFullExpanded?: boolean,
 *   zoom?: number,
 *   gapPx?: number
 * }} params
 */
export function plan2dLandLabelLayout({
  items = [],
  viewportWidth = 360,
  viewportHeight = 360,
  reservedRects = null,
  isCompact = false,
  isFullExpanded = false,
  zoom = 15,
  gapPx = 6
} = {}) {
  const w = Number(viewportWidth || 0);
  const h = Number(viewportHeight || 0);
  const placements = new Map();

  if (!Array.isArray(items) || items.length === 0 || w <= 0 || h <= 0) {
    return { placements, visibleCount: 0, hiddenInViewCount: 0, totalInViewCount: 0 };
  }

  const hudRects =
    Array.isArray(reservedRects) && reservedRects.length > 0
      ? reservedRects.filter(
          (r) => r && Number.isFinite(r.x) && Number.isFinite(r.y) && r.w > 0 && r.h > 0
        )
      : buildDefault2dHudRects({ viewportWidth: w, viewportHeight: h, isCompact });

  const edgePadX = 8;
  const topFloorY = isCompact ? 54 : 10;
  const bottomCeilY = Math.max(topFloorY + 32, h - 28);
  const labelGap = Math.max(2, Number(gapPx) || 6);
  const offsetStem = 14;
  const maxVisibleNonSelected = resolve2dLabelBudget({
    isCompact,
    isFullExpanded,
    viewportWidth: w,
    zoom
  });

  const cx = w / 2;
  const cy = h / 2;

  // Determine which items are actually inside the current viewport
  const inViewMargin = 20;
  const inViewItems = [];
  for (const item of items) {
    const inside =
      item.anchorX >= -inViewMargin &&
      item.anchorX <= w + inViewMargin &&
      Math.min(item.northY, item.southY) <= h + inViewMargin &&
      Math.max(item.northY, item.southY) >= -inViewMargin;
    if (!inside && !item.isSelected) {
      placements.set(item.id, {
        visible: false,
        placement: 'north',
        nudgeX: 0,
        nudgeY: 0,
        rect: null,
        suppressedReason: 'offscreen'
      });
    } else {
      inViewItems.push(item);
    }
  }

  // Sort in-view labels by:
  // 1) Selected land FIRST (always shown)
  // 2) Proximity rank (#1, #2, #3...) so map labels align cleanly with the Nearest Lands list
  // 3) Distance to viewport center (tie-breaker)
  const sorted = inViewItems.slice().sort((a, b) => {
    if (Boolean(a.isSelected) !== Boolean(b.isSelected)) return a.isSelected ? -1 : 1;
    const ra = Number.isFinite(Number(a.rankIndex)) ? Number(a.rankIndex) : Number.POSITIVE_INFINITY;
    const rb = Number.isFinite(Number(b.rankIndex)) ? Number(b.rankIndex) : Number.POSITIVE_INFINITY;
    if (ra !== rb) return ra - rb;
    const da = Math.hypot(a.anchorX - cx, (a.northY + a.southY) / 2 - cy);
    const db = Math.hypot(b.anchorX - cx, (b.northY + b.southY) / 2 - cy);
    return da - db;
  });

  const placedRects = [];
  let visibleCount = 0;
  let visibleNonSelectedCount = 0;
  let hiddenInViewCount = 0;

  const isInsideViewport = (rect) =>
    rect.x >= edgePadX - 1 &&
    rect.x + rect.w <= w - edgePadX + 1 &&
    rect.y >= topFloorY &&
    rect.y + rect.h <= bottomCeilY;

  const collidesWithHud = (rect) => hudRects.some((r) => rectsIntersect(rect, r, 4));
  const collidesWithPlaced = (rect) => placedRects.some((r) => rectsIntersect(rect, r, labelGap));

  const buildCandidate = (item, placement, extraDx, extraDy) => {
    const pillW = Math.max(40, Number(item.width) || 120);
    const pillH = Math.max(20, Number(item.height) || 28);
    const baseAnchorY = placement === 'south' ? item.southY : item.northY;

    // Horizontal clamp keeps the entire pill inside [edgePadX, w - edgePadX]
    let desiredLeft = item.anchorX - pillW / 2 + extraDx;
    const maxLeft = Math.max(edgePadX, w - edgePadX - pillW);
    desiredLeft = Math.max(edgePadX, Math.min(maxLeft, desiredLeft));
    const nudgeX = desiredLeft - (item.anchorX - pillW / 2);

    const rectY =
      placement === 'south'
        ? baseAnchorY + offsetStem + extraDy
        : baseAnchorY - offsetStem - pillH + extraDy;

    return {
      placement,
      nudgeX: Math.round(nudgeX),
      nudgeY: Math.round(extraDy),
      rect: {
        x: desiredLeft,
        y: rectY,
        w: pillW,
        h: pillH
      }
    };
  };

  for (const item of sorted) {
    const isSelected = Boolean(item.isSelected);

    if (!isSelected && visibleNonSelectedCount >= maxVisibleNonSelected) {
      hiddenInViewCount += 1;
      placements.set(item.id, {
        visible: false,
        placement: 'north',
        nudgeX: 0,
        nudgeY: 0,
        rect: null,
        suppressedReason: 'budget'
      });
      continue;
    }

    const pillW = Math.max(40, Number(item.width) || 120);
    const pillH = Math.max(20, Number(item.height) || 28);
    const sideShift = Math.round(Math.min(72, pillW * 0.52));
    const stepY = pillH + 8;

    // Ordered candidate slots: keep label tightly associated with its parcel first,
    // fanning cleanly north/south/left/right before stepping 1 tier away.
    const candidateSpecs = [
      ['north', 0, 0],
      ['south', 0, 0],
      ['north', -sideShift, 0],
      ['north', sideShift, 0],
      ['south', -sideShift, 0],
      ['south', sideShift, 0],
      ['north', 0, -stepY],
      ['south', 0, stepY],
      ['north', -sideShift, -stepY],
      ['north', sideShift, -stepY],
      ['south', -sideShift, stepY],
      ['south', sideShift, stepY]
    ];

    let chosen = null;
    for (const [placement, dx, dy] of candidateSpecs) {
      const cand = buildCandidate(item, placement, dx, dy);
      if (!isInsideViewport(cand.rect)) continue;
      if (collidesWithHud(cand.rect)) continue;
      if (collidesWithPlaced(cand.rect)) continue;
      chosen = cand;
      break;
    }

    if (!chosen && isSelected) {
      // Selected land label MUST remain visible: pick the cleanest slot inside the safe viewport band
      // (preferring non-HUD overlap even if anchor is near top/bottom edge).
      const preferSouth = item.northY - offsetStem - pillH < topFloorY;
      const fallbackPlacement = preferSouth ? 'south' : 'north';
      const baseAnchorY = fallbackPlacement === 'south' ? item.southY : item.northY;
      const rawRectY =
        fallbackPlacement === 'south'
          ? baseAnchorY + offsetStem
          : baseAnchorY - offsetStem - pillH;
      const clampedY = Math.max(topFloorY + 4, Math.min(bottomCeilY - pillH - 4, rawRectY));
      chosen = buildCandidate(item, fallbackPlacement, 0, clampedY - rawRectY);
    }

    if (chosen) {
      placedRects.push(chosen.rect);
      visibleCount += 1;
      if (!isSelected) visibleNonSelectedCount += 1;
      placements.set(item.id, {
        visible: true,
        placement: chosen.placement,
        nudgeX: chosen.nudgeX,
        nudgeY: chosen.nudgeY,
        rect: chosen.rect,
        suppressedReason: ''
      });
    } else {
      hiddenInViewCount += 1;
      placements.set(item.id, {
        visible: false,
        placement: 'north',
        nudgeX: 0,
        nudgeY: 0,
        rect: null,
        suppressedReason: 'overlap'
      });
    }
  }

  return {
    placements,
    visibleCount,
    hiddenInViewCount,
    totalInViewCount: inViewItems.length
  };
}
