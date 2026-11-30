export const WELCOME_SLIDE_WIDTH_PCT = 86;
export const WELCOME_SLIDE_GAP_PCT = 3;
export const WELCOME_SLIDE_STRIDE_PCT = WELCOME_SLIDE_WIDTH_PCT + WELCOME_SLIDE_GAP_PCT;

/**
 * Returns the track translateX percentage for a horizontal peeking card deck.
 * - Step 1 sits flush left so Step 2 visibly peeks in from the right edge (11% peek).
 * - Middle steps center cleanly so both previous & next cards peek on either side.
 * - Final step sits flush right so the previous card peeks on the left edge (11% peek).
 */
export function getWelcomeSwipeTrackOffsetPct(stepIndex, totalSteps = 4) {
  const safeTotal = Math.max(1, Math.floor(Number(totalSteps) || 1));
  const clamped = Math.max(0, Math.min(safeTotal - 1, Math.floor(Number(stepIndex) || 0)));
  if (safeTotal === 1 || clamped === 0) return 0;

  const totalTrackPct = safeTotal * WELCOME_SLIDE_STRIDE_PCT - WELCOME_SLIDE_GAP_PCT;
  if (clamped === safeTotal - 1) {
    return -(totalTrackPct - 100);
  }
  const centerLeftMarginPct = (100 - WELCOME_SLIDE_WIDTH_PCT) / 2;
  return centerLeftMarginPct - clamped * WELCOME_SLIDE_STRIDE_PCT;
}

/**
 * Applies tactile rubber-band resistance at the first/last intro step edges.
 */
export function applyWelcomeSwipeRubberBand(deltaX, stepIndex, totalSteps = 4) {
  const dx = Number(deltaX) || 0;
  const safeTotal = Math.max(1, Math.floor(Number(totalSteps) || 1));
  const atStart = stepIndex <= 0 && dx > 0;
  const atEnd = stepIndex >= safeTotal - 1 && dx < 0;
  if (atStart || atEnd) {
    return Math.max(-56, Math.min(56, Math.round(dx * 0.26)));
  }
  return Math.max(-260, Math.min(260, Math.round(dx)));
}

/**
 * Resolves the target step index after a horizontal drag/flick gesture completes.
 * Swipe left (negative deltaX) advances to the next step; swipe right goes back.
 */
export function resolveWelcomeSwipeStep({
  currentIndex = 0,
  totalSteps = 4,
  deltaX = 0,
  durationMs = 250
}) {
  const safeTotal = Math.max(1, Math.floor(Number(totalSteps) || 1));
  const safeIdx = Math.max(0, Math.min(safeTotal - 1, Math.floor(Number(currentIndex) || 0)));
  const dx = Number(deltaX) || 0;
  const absDx = Math.abs(dx);
  const safeDuration = Math.max(1, Number(durationMs) || 250);
  const velocityPxPerMs = absDx / safeDuration;

  const crossedDistance = absDx >= 36;
  const crossedFlick = absDx >= 18 && velocityPxPerMs >= 0.35;
  if (!crossedDistance && !crossedFlick) {
    return safeIdx;
  }

  if (dx < 0) {
    return Math.min(safeTotal - 1, safeIdx + 1);
  }
  return Math.max(0, safeIdx - 1);
}
