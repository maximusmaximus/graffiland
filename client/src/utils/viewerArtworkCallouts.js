/**
 * Pure geometric layout & leader-line helper for 3D artwork callout labels inside
 * `SculptureViewer3D` (Model Details 3D view).
 *
 * Positions crisp non-overlapping label pills around the projected 3D artwork(s)
 * on the land, strictly avoiding corner HUD zones and viewport edges, and computes
 * sleek elbow leader lines + arrowhead polygons pointing directly to each artwork.
 */

import { formatLeaderPolylinePoints, routeLeaderPolyline } from './map3dLabelOverlay.js';

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function rectOverlapArea(a, b, pad = 4) {
  if (!a || !b) return 0;
  const ax1 = a.x - pad;
  const ay1 = a.y - pad;
  const ax2 = a.x + a.w + pad;
  const ay2 = a.y + a.h + pad;
  const bx1 = b.x;
  const by1 = b.y;
  const bx2 = b.x + b.w;
  const by2 = b.y + b.h;
  const ox = Math.max(0, Math.min(ax2, bx2) - Math.max(ax1, bx1));
  const oy = Math.max(0, Math.min(ay2, by2) - Math.max(ay1, by1));
  return ox * oy;
}

export function buildViewerHudReservedRects({
  viewportWidth = 800,
  viewportHeight = 520,
  hasTopLeft = true,
  hasTopRight = true,
  hasBottomLeft = true,
  hasBottomRight = true
} = {}) {
  const w = Math.max(160, Number(viewportWidth) || 800);
  const h = Math.max(140, Number(viewportHeight) || 520);
  const rects = [];
  if (hasTopLeft) {
    rects.push({ x: 0, y: 0, w: Math.min(w * 0.56, 390), h: 74 });
  }
  if (hasTopRight) {
    rects.push({ x: Math.max(0, w - Math.min(w * 0.46, 350)), y: 0, w: Math.min(w * 0.46, 350), h: 74 });
  }
  if (hasBottomLeft) {
    rects.push({ x: 0, y: Math.max(0, h - 92), w: Math.min(w * 0.72, 460), h: 92 });
  }
  if (hasBottomRight) {
    rects.push({ x: Math.max(0, w - Math.min(w * 0.5, 390)), y: Math.max(0, h - 52), w: Math.min(w * 0.5, 390), h: 52 });
  }
  return rects;
}

function estimatePillWidth(title, viewportWidth, extraWidthPx = 0) {
  const clean = String(title || '3D Artwork').trim();
  const capped = clean.length > 26 ? `${clean.slice(0, 25).trimEnd()}…` : clean;
  const extra = Math.max(0, Number(extraWidthPx) || 0);
  const maxW = Math.max(108 + extra, Math.min(220 + extra, Math.round(viewportWidth * 0.44)));
  const est = Math.round(42 + capped.length * 6.8 + extra);
  return clamp(est, 92 + extra, maxW);
}

export function buildArrowheadPoints(fromX, fromY, toX, toY, headLen = 7, spreadRad = 0.45) {
  const dx = toX - fromX;
  const dy = toY - fromY;
  if (Math.hypot(dx, dy) < 4) return '';
  const angle = Math.atan2(dy, dx);
  const x1 = toX - headLen * Math.cos(angle - spreadRad);
  const y1 = toY - headLen * Math.sin(angle - spreadRad);
  const x2 = toX - headLen * Math.cos(angle + spreadRad);
  const y2 = toY - headLen * Math.sin(angle + spreadRad);
  return `${toX.toFixed(1)},${toY.toFixed(1)} ${x1.toFixed(1)},${y1.toFixed(1)} ${x2.toFixed(1)},${y2.toFixed(1)}`;
}

/**
 * Computes non-overlapping callout label rects and glowing elbow leader lines
 * pointing to each projected 3D artwork on the land inside `SculptureViewer3D`.
 */
export function computeViewerArtworkCallouts({
  items = [],
  viewportWidth = 800,
  viewportHeight = 520,
  reservedRects = [],
  marginPx = 12
} = {}) {
  const w = Math.max(160, Number(viewportWidth) || 800);
  const h = Math.max(140, Number(viewportHeight) || 520);
  const pad = Math.max(6, Number(marginPx) || 12);

  // Place primary artwork first so it gets the cleanest spotlight anchor
  const ordered = [...(items || [])]
    .filter((it) => it && it.visible !== false && Number.isFinite(it.targetX) && Number.isFinite(it.targetY))
    .sort((a, b) => (b.isPrimary ? 1 : 0) - (a.isPrimary ? 1 : 0));

  const placedRects = [];
  const results = [];

  for (const item of ordered) {
    const tx = clamp(Number(item.targetX), pad, w - pad);
    const ty = clamp(Number(item.targetY), pad, h - pad);
    const title = String(item.title || '3D Artwork').trim() || '3D Artwork';
    const displayTitle = title.length > 26 ? `${title.slice(0, 25).trimEnd()}…` : title;
    const pillW =
      Number(item.pillWidth) > 0
        ? Number(item.pillWidth)
        : estimatePillWidth(displayTitle, w, item.extraWidthPx);
    const pillH = Number(item.pillHeight) > 0 ? Number(item.pillHeight) : 28;

    const minX = pad;
    const maxX = Math.max(pad, w - pad - pillW);
    const minY = pad;
    const maxY = Math.max(pad, h - pad - pillH);

    // Candidate positions around the projected artwork:
    // Prefer upper-right / upper-left (just above the model & clear of top corner HUD), then side-right/left, then below.
    const preferRightFirst = tx <= w * 0.56;
    const liftNear = 54;
    const liftFar = 88;
    const sideOffset = Math.min(110, Math.max(54, Math.round(w * 0.14)));

    const rawCandidates = preferRightFirst
      ? [
          { side: 'right', x: tx + sideOffset, y: ty - liftNear },
          { side: 'left', x: tx - sideOffset - pillW, y: ty - liftNear },
          { side: 'top', x: tx - pillW / 2, y: ty - liftFar },
          { side: 'right', x: tx + sideOffset + 24, y: ty - pillH / 2 },
          { side: 'left', x: tx - sideOffset - 24 - pillW, y: ty - pillH / 2 },
          { side: 'right', x: tx + sideOffset, y: ty - liftFar },
          { side: 'left', x: tx - sideOffset - pillW, y: ty - liftFar },
          { side: 'right', x: tx + sideOffset, y: ty + 34 },
          { side: 'left', x: tx - sideOffset - pillW, y: ty + 34 },
          { side: 'bottom', x: tx - pillW / 2, y: ty + 52 }
        ]
      : [
          { side: 'left', x: tx - sideOffset - pillW, y: ty - liftNear },
          { side: 'right', x: tx + sideOffset, y: ty - liftNear },
          { side: 'top', x: tx - pillW / 2, y: ty - liftFar },
          { side: 'left', x: tx - sideOffset - 24 - pillW, y: ty - pillH / 2 },
          { side: 'right', x: tx + sideOffset + 24, y: ty - pillH / 2 },
          { side: 'left', x: tx - sideOffset - pillW, y: ty - liftFar },
          { side: 'right', x: tx + sideOffset, y: ty - liftFar },
          { side: 'left', x: tx - sideOffset - pillW, y: ty + 34 },
          { side: 'right', x: tx + sideOffset, y: ty + 34 },
          { side: 'bottom', x: tx - pillW / 2, y: ty + 52 }
        ];

    const targetKeepOut = { x: tx - 18, y: ty - 14, w: 36, h: 28 };
    let bestCand = null;
    let bestScore = Infinity;

    for (let i = 0; i < rawCandidates.length; i += 1) {
      const c = rawCandidates[i];
      const cx = clamp(c.x, minX, maxX);
      const cy = clamp(c.y, minY, maxY);
      const rect = { x: cx, y: cy, w: pillW, h: pillH };

      let hudOverlap = 0;
      for (const r of reservedRects || []) {
        hudOverlap += rectOverlapArea(rect, r, 6);
      }
      let peerOverlap = 0;
      for (const r of placedRects) {
        peerOverlap += rectOverlapArea(rect, r, 6);
      }
      const selfOverlap = rectOverlapArea(rect, targetKeepOut, 2);
      const centerDist = Math.hypot(cx + pillW / 2 - tx, cy + pillH / 2 - ty);
      const tooClosePenalty = centerDist < 38 ? (38 - centerDist) * 18 : 0;
      const clampShift = Math.hypot(cx - c.x, cy - c.y);

      const score =
        hudOverlap * 45 +
        peerOverlap * 45 +
        selfOverlap * 28 +
        tooClosePenalty +
        clampShift * 3 +
        i * 12;

      if (score < bestScore) {
        bestScore = score;
        bestCand = { side: c.side, x: Math.round(cx), y: Math.round(cy), rect };
      }
      if (hudOverlap === 0 && peerOverlap === 0 && selfOverlap === 0 && tooClosePenalty === 0 && clampShift < 2) {
        bestCand = { side: c.side, x: Math.round(cx), y: Math.round(cy), rect };
        break;
      }
    }

    const chosen = bestCand || {
      side: 'top',
      x: Math.round(clamp(tx - pillW / 2, minX, maxX)),
      y: Math.round(clamp(ty - 64, minY, maxY)),
      rect: {
        x: Math.round(clamp(tx - pillW / 2, minX, maxX)),
        y: Math.round(clamp(ty - 64, minY, maxY)),
        w: pillW,
        h: pillH
      }
    };
    placedRects.push(chosen.rect);

    // Determine exact leader start & sleek horizontal elbow based on actual pill-vs-target geometry
    const pillCenterX = chosen.x + pillW / 2;
    const pillCenterY = chosen.y + pillH / 2;
    const stubPx = 14;
    let fromX;
    let fromY;
    let elbowX;
    let elbowY;
    let resolvedSide = chosen.side;

    if (chosen.x >= tx + 10) {
      // Pill sits to the right of target
      resolvedSide = 'right';
      fromX = chosen.x;
      fromY = pillCenterY;
      elbowX = Math.max(tx + 4, fromX - stubPx);
      elbowY = fromY;
    } else if (chosen.x + pillW <= tx - 10) {
      // Pill sits to the left of target
      resolvedSide = 'left';
      fromX = chosen.x + pillW;
      fromY = pillCenterY;
      elbowX = Math.min(tx - 4, fromX + stubPx);
      elbowY = fromY;
    } else if (chosen.y + pillH <= ty) {
      // Pill sits directly above target
      resolvedSide = 'top';
      fromX = pillCenterX;
      fromY = chosen.y + pillH;
      elbowX = fromX;
      elbowY = Math.min(ty - 4, fromY + 10);
    } else {
      // Pill sits below target
      resolvedSide = 'bottom';
      fromX = pillCenterX;
      fromY = chosen.y;
      elbowX = fromX;
      elbowY = Math.max(ty + 4, fromY - 10);
    }

    const arrowPoints = buildArrowheadPoints(elbowX, elbowY, tx, ty, item.isPrimary ? 7.5 : 6, 0.44);

    results.push({
      id: item.id,
      title,
      displayTitle,
      isPrimary: Boolean(item.isPrimary),
      canEdit: Boolean(item.canEdit),
      side: resolvedSide,
      pillX: chosen.x,
      pillY: chosen.y,
      pillW,
      pillH,
      fromX: Math.round(fromX),
      fromY: Math.round(fromY),
      elbowX: Math.round(elbowX),
      elbowY: Math.round(elbowY),
      targetX: Math.round(tx),
      targetY: Math.round(ty),
      polylinePoints: `${Math.round(fromX)},${Math.round(fromY)} ${Math.round(elbowX)},${Math.round(elbowY)} ${Math.round(tx)},${Math.round(ty)}`,
      arrowPoints
    });
  }

  if (results.length > 1 || (Array.isArray(reservedRects) && reservedRects.length > 0)) {
    const hudObstacles = Array.isArray(reservedRects) ? reservedRects : [];
    for (let i = 0; i < results.length; i += 1) {
      const cur = results[i];
      const obstacles = [...hudObstacles];
      for (let j = 0; j < results.length; j += 1) {
        if (j === i) continue;
        const peer = results[j];
        obstacles.push({ x: peer.pillX, y: peer.pillY, w: peer.pillW, h: peer.pillH });
      }
      const routed = routeLeaderPolyline(
        [
          { x: cur.fromX, y: cur.fromY },
          { x: cur.elbowX, y: cur.elbowY },
          { x: cur.targetX, y: cur.targetY }
        ],
        obstacles,
        { pad: 3, clearance: 6, viewportWidth: w, viewportHeight: h }
      );
      if (routed.length >= 2) {
        const prevPt = routed[routed.length - 2];
        const endPt = routed[routed.length - 1];
        cur.leaderPoints = routed;
        cur.polylinePoints = formatLeaderPolylinePoints(routed);
        cur.arrowPoints = buildArrowheadPoints(
          prevPt.x,
          prevPt.y,
          endPt.x,
          endPt.y,
          cur.isPrimary ? 7.5 : 6,
          0.44
        );
      }
    }
  }

  return results;
}
