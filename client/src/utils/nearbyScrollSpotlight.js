/**
 * Pure scroll-spotlight and single-object isolation helpers for MobileMapSheet
 * ("Nearby Objects" and expanded Land sculpture lists).
 *
 * Behavior:
 * - At the top of the scroll list (where the user targets the Land), mode is
 *   'land-overview' so the 3D preview shows the Land and ALL objects/labels.
 * - As the user scrolls down through object cards, the single card closest to
 *   the vertical focus band of the bottom scroll viewport becomes targeted:
 *   only that card stays crisp/highlighted (others fade), and the 3D preview
 *   centers tightly on that object while hiding sibling objects and other labels.
 * - Scrolling back to the top returns smoothly to 'land-overview' showing all objects.
 */

export const SCROLL_SPOTLIGHT_TOP_RETURN_PX = 28;
export const SCROLL_EDGE_FADE_THRESHOLD_PX = 6;
export const SCROLL_RETURN_ALL_PILL_MIN_TOP_PX = 96;

/**
 * Computes whether the scroll container has overflow above or below the current fold
 * so top/bottom depth gradients accurately signal additional scrollable content.
 */
export function computeScrollEdgeFadeState({
  scrollTop = 0,
  scrollHeight = 0,
  clientHeight = 0,
  thresholdPx = SCROLL_EDGE_FADE_THRESHOLD_PX
} = {}) {
  const top = Math.max(0, Number(scrollTop) || 0);
  const total = Math.max(0, Number(scrollHeight) || 0);
  const view = Math.max(0, Number(clientHeight) || 0);
  const thresh = Math.max(1, Number(thresholdPx) || SCROLL_EDGE_FADE_THRESHOLD_PX);
  const maxScroll = Math.max(0, total - view);
  return {
    canScrollUp: top > thresh && maxScroll > thresh,
    canScrollDown: maxScroll - top > thresh
  };
}

/**
 * Resolves which single object card (if any) is targeted by the current scroll
 * position inside MobileMapSheet's bottom list.
 *
 * @param {object} params
 * @param {number} params.scrollTop - Current scrollTop of the list container.
 * @param {number} params.containerTop - Bounding client top of the scroll container.
 * @param {number} params.containerHeight - Visible clientHeight of the scroll container.
 * @param {number} [params.topReturnThresholdPx] - ScrollTop at/below which we stay in Land overview.
 * @param {'objects'|'lands'} [params.listTab] - Active MobileMapSheet list tab.
 * @param {Array<{id: string, parcelId?: string, top: number, bottom: number}>} [params.items] - Candidate object card rects.
 * @param {Array<{parcelId?: string, top: number, bottom: number}>} [params.landHeaderRects] - Land card header rects (used in 'lands' tab so land headers keep Land overview active).
 */
export function resolveScrollSpotlightState({
  scrollTop = 0,
  containerTop = 0,
  containerHeight = 0,
  topReturnThresholdPx = SCROLL_SPOTLIGHT_TOP_RETURN_PX,
  listTab = 'objects',
  items = [],
  landHeaderRects = []
} = {}) {
  const safeTop = Math.max(0, Number(scrollTop) || 0);
  const safeContainerTop = Number(containerTop) || 0;
  const safeHeight = Math.max(0, Number(containerHeight) || 0);
  const threshold = Math.max(0, Number(topReturnThresholdPx) || SCROLL_SPOTLIGHT_TOP_RETURN_PX);

  const emptyResult = {
    mode: 'land-overview',
    focusedSculptureId: '',
    focusedParcelId: '',
    focusedIndex: -1
  };

  if (!Array.isArray(items) || items.length === 0 || safeHeight <= 0) {
    return emptyResult;
  }

  // Returning to (or resting at) the top of the view always restores the full Land overview.
  if (safeTop <= threshold) {
    return emptyResult;
  }

  const focusLineY = safeContainerTop + safeHeight * 0.5;
  const maxWindowDist = Math.max(safeHeight * 0.55, 88);

  let bestItem = null;
  let bestIndex = -1;
  let bestDist = Infinity;

  for (let i = 0; i < items.length; i += 1) {
    const item = items[i];
    if (!item || !item.id) continue;
    const itemTop = Number(item.top);
    const itemBottom = Number(item.bottom);
    if (!Number.isFinite(itemTop) || !Number.isFinite(itemBottom) || itemBottom <= itemTop) {
      continue;
    }
    const itemCenter = (itemTop + itemBottom) * 0.5;
    const dist = Math.abs(itemCenter - focusLineY);
    if (dist < bestDist) {
      bestDist = dist;
      bestItem = item;
      bestIndex = i;
    }
  }

  if (!bestItem || bestDist > maxWindowDist) {
    return emptyResult;
  }

  // In the Lands tab, only spotlight a nested sculpture when the user has scrolled
  // past the Land card header into its sculptures (so viewing any Land header shows all objects).
  if (listTab === 'lands' && Array.isArray(landHeaderRects) && landHeaderRects.length > 0) {
    let closestLandHeaderDist = Infinity;
    for (const hdr of landHeaderRects) {
      if (!hdr) continue;
      const hTop = Number(hdr.top);
      const hBottom = Number(hdr.bottom);
      if (!Number.isFinite(hTop) || !Number.isFinite(hBottom) || hBottom <= hTop) continue;
      const hCenter = (hTop + hBottom) * 0.5;
      const d = Math.abs(hCenter - focusLineY);
      if (d < closestLandHeaderDist) closestLandHeaderDist = d;
    }
    if (closestLandHeaderDist <= bestDist + 14) {
      return emptyResult;
    }
  }

  return {
    mode: 'object-focus',
    focusedSculptureId: String(bestItem.id),
    focusedParcelId: String(bestItem.parcelId || ''),
    focusedIndex: bestIndex
  };
}

/**
 * Filters a sculpture list down to ONLY the focused sculpture while single-object
 * isolation mode is active. Falls back safely to the full list when isolation is off
 * or if the target ID is not present.
 */
export function filterIsolatedFocusedSculptures(
  sculptures = [],
  { isolateFocusedSculpture = false, focusedSculptureId = '' } = {}
) {
  const list = Array.isArray(sculptures) ? sculptures : [];
  if (!isolateFocusedSculpture) return list;
  const targetId = String(focusedSculptureId || '').trim();
  if (!targetId) return list;
  const matched = list.filter((sc) => sc && String(sc.id || '').trim() === targetId);
  return matched.length > 0 ? matched : list;
}

/**
 * Returns true when the floating 1-tap "↑ All objects" return pill should show
 * at the top of the bottom scroll list (user is actively focusing an object and
 * has scrolled deep enough that the top Land overview bar is out of view).
 */
export function shouldShowReturnToAllObjectsPill({
  scrollTop = 0,
  focusedSculptureId = '',
  minScrollTopPx = SCROLL_RETURN_ALL_PILL_MIN_TOP_PX
} = {}) {
  const top = Math.max(0, Number(scrollTop) || 0);
  const thresh = Math.max(
    SCROLL_SPOTLIGHT_TOP_RETURN_PX + 1,
    Number(minScrollTopPx) || SCROLL_RETURN_ALL_PILL_MIN_TOP_PX
  );
  return Boolean(String(focusedSculptureId || '').trim()) && top >= thresh;
}

/**
 * Decides what tapping an object card should do:
 * - If scroll-spotlight is active and the tapped card is currently FADED (not the
 *   targeted card), first tap centers & previews that object in 3D ('focus-preview').
 * - Otherwise (tapping the already-focused card, or tapping any unfaded card at the
 *   top Land overview), open full sculpture details immediately ('open-details').
 */
export function resolveObjectCardTapAction({
  sculptureId = '',
  scrollFocusedSculptureId = ''
} = {}) {
  const scId = String(sculptureId || '').trim();
  const focusedId = String(scrollFocusedSculptureId || '').trim();
  if (focusedId && scId && focusedId !== scId) {
    return 'focus-preview';
  }
  return 'open-details';
}

/**
 * Computes the exact scrollTop needed to center a tapped card vertically inside the
 * bottom scroll list while staying safely below the top Land-overview return threshold
 * (so tapping the first card while scrolled never accidentally resets out of object focus).
 */
export function computeCenteredCardScrollTop({
  containerScrollTop = 0,
  containerTop = 0,
  containerHeight = 0,
  itemTop = 0,
  itemHeight = 0,
  maxScrollTop = Infinity,
  minFocusedScrollTop = SCROLL_SPOTLIGHT_TOP_RETURN_PX + 8
} = {}) {
  const curScroll = Math.max(0, Number(containerScrollTop) || 0);
  const cTop = Number(containerTop) || 0;
  const cHeight = Math.max(0, Number(containerHeight) || 0);
  const iTop = Number(itemTop) || 0;
  const iHeight = Math.max(0, Number(itemHeight) || 0);
  const maxTop = Number.isFinite(Number(maxScrollTop))
    ? Math.max(0, Number(maxScrollTop))
    : Infinity;
  const minFloor = Math.min(maxTop, Math.max(0, Number(minFocusedScrollTop) || 0));

  const itemCenterInContent = curScroll + (iTop - cTop) + iHeight * 0.5;
  const idealScrollTop = Math.round(itemCenterInContent - cHeight * 0.5);
  return Math.max(minFloor, Math.min(maxTop, idealScrollTop));
}

