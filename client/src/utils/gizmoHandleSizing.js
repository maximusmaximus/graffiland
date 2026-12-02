/**
 * Shared proportional 3D gizmo handle sizing helpers.
 * Keeps handle balls on the edges/faces of selection rectangles at 15% of the rectangle side
 * across all views (Model Editor, AR Transform Gizmo, and 3D Map Prism View) so handles never
 * engulf small models or lose proportion on large structures.
 */

export const GIZMO_BALL_SIDE_FRACTION = 0.15;
export const GIZMO_BALL_RADIUS_FRACTION = GIZMO_BALL_SIDE_FRACTION / 2; // diameter = 15% => radius = 7.5%

function positiveSpan(value, fallback = 0.25) {
  const n = Number(value);
  return Number.isFinite(n) && n > 0.02 ? n : fallback;
}

/**
 * Computes proportional 3D gizmo radii for a bounding box `(footW, footH, footD)`.
 * - Corner scale balls: diameter = 15% of the base rectangle's shorter side (capped against min box side).
 * - Face move balls: diameter = 15% of that specific face's shorter side (`top`, `front`, `back`, `right`, `left`).
 * - Bars scale cleanly with corner balls while invisible hit zones stay generous for mouse/touch.
 *
 * @param {{ footW?: number, footH?: number, footD?: number }} dims
 */
export function computeBoxGizmoSizing({ footW = 1, footH = 1, footD = 1 } = {}) {
  const w = positiveSpan(footW, 0.25);
  const h = positiveSpan(footH, 0.25);
  const d = positiveSpan(footD, 0.25);

  const minSide = Math.min(w, h, d);
  const baseShortSide = Math.min(w, d);
  // Keep corner ball diameter at 15% of the box side (bounded by base rectangle & overall min side)
  const cornerRefSide = Math.min(baseShortSide, Math.max(minSide * 1.15, minSide));
  const cornerRadius = cornerRefSide * GIZMO_BALL_RADIUS_FRACTION;

  const topSide = Math.min(w, d);
  const frontBackSide = Math.min(w, h);
  const leftRightSide = Math.min(d, h);

  const faceBallRadii = {
    top: topSide * GIZMO_BALL_RADIUS_FRACTION,
    front: frontBackSide * GIZMO_BALL_RADIUS_FRACTION,
    back: frontBackSide * GIZMO_BALL_RADIUS_FRACTION,
    right: leftRightSide * GIZMO_BALL_RADIUS_FRACTION,
    left: leftRightSide * GIZMO_BALL_RADIUS_FRACTION
  };

  const maxFaceRadius = Math.max(...Object.values(faceBallRadii));
  const barRadius = Math.max(0.004, cornerRadius * 0.34);
  const hitRadius = Math.max(0.055, Math.max(cornerRadius, maxFaceRadius) * 2.2);

  return {
    cornerRadius,
    faceBallRadii,
    barRadius,
    hitRadius,
    // Convenience diameters for testing / telemetry
    cornerDiameter: cornerRadius * 2,
    faceBallDiameters: {
      top: faceBallRadii.top * 2,
      front: faceBallRadii.front * 2,
      back: faceBallRadii.back * 2,
      right: faceBallRadii.right * 2,
      left: faceBallRadii.left * 2
    }
  };
}

/**
 * Computes screen-space corner ball radius for a projected 2D/3D rectangle edge in pixels,
 * targeting 15% diameter of the rectangle's shorter projected edge while staying comfortably clickable.
 *
 * @param {number} minEdgePixels
 * @param {{ minRadiusPx?: number, maxRadiusPx?: number, isActive?: boolean }} [opts]
 */
export function computeScreenEdgeBallRadius(
  minEdgePixels,
  { minRadiusPx = 3, maxRadiusPx = 12, isActive = false } = {}
) {
  const edge = Number(minEdgePixels);
  const base = Number.isFinite(edge) && edge > 0 ? edge * GIZMO_BALL_RADIUS_FRACTION : 4.5;
  const clamped = Math.max(minRadiusPx, Math.min(maxRadiusPx, base));
  return Number((isActive ? Math.min(maxRadiusPx + 2.5, clamped * 1.28) : clamped).toFixed(3));
}
