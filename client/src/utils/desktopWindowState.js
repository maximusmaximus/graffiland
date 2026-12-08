// @ts-check

/**
 * Pure state machine for SPRAY.LAND desktop view windowing:
 *  - Minimize any desktop view (including Notifications and the browse sidebar)
 *    into a bottom dock tab without unmounting its state.
 *  - Expand / restore any desktop view independently (persisted across minimize/restore).
 *  - Switch between docked and active views with 1 click (auto-docking the currently
 *    visible overlay so backdrops never double-stack awkwardly).
 *  - Reorder bottom dock tabs via drag-and-drop or keyboard arrows.
 *  - Show the bottom dock whenever at least 1 open window is minimized, displaying
 *    both minimized tabs and the active visible view tab (with optional live badges).
 *
 * @typedef {{
 *   minimizedIds: string[],
 *   expandedOverrides: Record<string, boolean>,
 *   dockOrder: string[],
 *   focusOrder: string[]
 * }} DesktopWindowState
 *
 * @typedef {{
 *   id: string,
 *   title: string,
 *   emoji?: string,
 *   badgeCount?: number,
 *   badgeText?: string,
 *   badgeTone?: 'pink' | 'teal' | 'gold',
 *   badgeLabel?: string,
 *   isSidebar?: boolean,
 *   defaultExpanded?: boolean,
 *   canClose?: boolean,
 *   blocksMap?: boolean,
 *   onClose?: () => void
 * }} DesktopWindowDescriptor
 */

export const SIDEBAR_WINDOW_ID = 'sidebar';
export const NOTIFICATIONS_WINDOW_ID = 'notifications';

/** @returns {DesktopWindowState} */
export function createInitialDesktopWindowState() {
  return {
    minimizedIds: [],
    expandedOverrides: {},
    dockOrder: [],
    focusOrder: []
  };
}

/**
 * @param {DesktopWindowState} state
 * @param {string} id
 */
export function isWindowMinimized(state, id) {
  return Array.isArray(state?.minimizedIds) && state.minimizedIds.includes(id);
}

/**
 * @param {DesktopWindowState} state
 * @param {string} id
 * @param {boolean} [defaultExpanded=false]
 */
export function isWindowExpanded(state, id, defaultExpanded = false) {
  if (state?.expandedOverrides && Object.prototype.hasOwnProperty.call(state.expandedOverrides, id)) {
    return Boolean(state.expandedOverrides[id]);
  }
  return Boolean(defaultExpanded);
}

/**
 * Ensures `id` is tracked in `dockOrder` without jumping its position if already present.
 * @param {string[]} order
 * @param {string} id
 */
function appendUnique(order, id) {
  return order.includes(id) ? order : [...order, id];
}

/**
 * Brings `id` to the end (front) of `focusOrder`.
 * @param {string[]} order
 * @param {string} id
 */
function moveToEnd(order, id) {
  return [...order.filter((x) => x !== id), id];
}

/**
 * Minimize `id` into the bottom dock.
 * @param {DesktopWindowState} state
 * @param {string} id
 * @returns {DesktopWindowState}
 */
export function minimizeWindow(state, id) {
  if (!id) return state;
  const minimizedIds = appendUnique(state.minimizedIds, id);
  const dockOrder = appendUnique(state.dockOrder, id);
  if (minimizedIds === state.minimizedIds && dockOrder === state.dockOrder) return state;
  return {
    ...state,
    minimizedIds,
    dockOrder
  };
}

/**
 * Restore (un-minimize) and focus `id`. Optionally auto-minimizes currently visible
 * overlay IDs (e.g. when switching tabs from the bottom dock) so the restored view
 * appears cleanly without overlapping dark backdrops.
 *
 * @param {DesktopWindowState} state
 * @param {string} id
 * @param {{ dockOtherIds?: string[] }} [options]
 * @returns {DesktopWindowState}
 */
export function restoreWindow(state, id, options = {}) {
  if (!id) return state;
  const dockOtherIds = Array.isArray(options?.dockOtherIds) ? options.dockOtherIds : [];
  let minimizedIds = state.minimizedIds.filter((x) => x !== id);
  let dockOrder = state.dockOrder;

  for (const otherId of dockOtherIds) {
    if (!otherId || otherId === id) continue;
    minimizedIds = appendUnique(minimizedIds, otherId);
    dockOrder = appendUnique(dockOrder, otherId);
  }

  if (minimizedIds.length > 0) {
    dockOrder = appendUnique(dockOrder, id);
  } else {
    dockOrder = [];
  }

  return {
    ...state,
    minimizedIds,
    dockOrder,
    focusOrder: moveToEnd(state.focusOrder, id)
  };
}

/**
 * Focus an already-open window without altering other minimized windows.
 * @param {DesktopWindowState} state
 * @param {string} id
 * @returns {DesktopWindowState}
 */
export function focusWindow(state, id) {
  if (!id) return state;
  const alreadyTop =
    state.focusOrder.length > 0 && state.focusOrder[state.focusOrder.length - 1] === id;
  if (alreadyTop && !state.minimizedIds.includes(id)) return state;
  const nextMin = state.minimizedIds.filter((x) => x !== id);
  return {
    ...state,
    minimizedIds: nextMin,
    dockOrder: nextMin.length > 0 ? appendUnique(state.dockOrder, id) : [],
    focusOrder: moveToEnd(state.focusOrder, id)
  };
}

/**
 * Toggle expanded / restored state for `id`. If `id` was minimized, restores it too.
 * @param {DesktopWindowState} state
 * @param {string} id
 * @param {boolean} [defaultExpanded=false]
 * @returns {DesktopWindowState}
 */
export function toggleExpandWindow(state, id, defaultExpanded = false) {
  if (!id) return state;
  const current = isWindowExpanded(state, id, defaultExpanded);
  const nextExpanded = !current;
  const minimizedIds = state.minimizedIds.filter((x) => x !== id);
  const dockOrder = minimizedIds.length > 0 ? appendUnique(state.dockOrder, id) : [];
  return {
    ...state,
    minimizedIds,
    dockOrder,
    focusOrder: moveToEnd(state.focusOrder, id),
    expandedOverrides: {
      ...state.expandedOverrides,
      [id]: nextExpanded
    }
  };
}

/**
 * Explicitly set expanded state for `id` (used when syncing with controlled expand logic).
 * @param {DesktopWindowState} state
 * @param {string} id
 * @param {boolean} expanded
 * @returns {DesktopWindowState}
 */
export function setWindowExpanded(state, id, expanded) {
  if (!id) return state;
  if (state.expandedOverrides[id] === Boolean(expanded)) return state;
  return {
    ...state,
    expandedOverrides: {
      ...state.expandedOverrides,
      [id]: Boolean(expanded)
    }
  };
}

/**
 * Reorder tabs inside the bottom dock by moving `draggedId` relative to `targetId`.
 * Preserves any off-dock entries while locking in the exact visible order.
 *
 * @param {DesktopWindowState} state
 * @param {string} draggedId
 * @param {string} targetId
 * @param {string[]} visibleTabIds
 * @param {'before' | 'after' | 'auto'} [placement='auto']
 * @returns {DesktopWindowState}
 */
export function reorderDockTabs(state, draggedId, targetId, visibleTabIds, placement = 'auto') {
  if (!draggedId || !targetId || draggedId === targetId) return state;
  const baseOrder = Array.isArray(visibleTabIds) && visibleTabIds.length > 0
    ? [...visibleTabIds]
    : [...state.dockOrder];

  const fromIdx = baseOrder.indexOf(draggedId);
  const toIdx = baseOrder.indexOf(targetId);
  if (fromIdx === -1 || toIdx === -1) return state;

  baseOrder.splice(fromIdx, 1);
  let insertIdx = baseOrder.indexOf(targetId);
  if (placement === 'after' || (placement === 'auto' && fromIdx < toIdx)) {
    insertIdx += 1;
  }
  baseOrder.splice(insertIdx, 0, draggedId);

  const rest = state.dockOrder.filter((id) => !baseOrder.includes(id));
  const nextOrder = [...baseOrder, ...rest];
  if (
    nextOrder.length === state.dockOrder.length &&
    nextOrder.every((id, idx) => id === state.dockOrder[idx])
  ) {
    return state;
  }
  return {
    ...state,
    dockOrder: nextOrder
  };
}

/**
 * Prune any window IDs that are no longer open so re-opening starts fresh.
 * @param {DesktopWindowState} state
 * @param {string[]} openIds
 * @returns {DesktopWindowState}
 */
export function pruneClosedWindows(state, openIds) {
  const openSet = new Set(openIds);
  const nextMin = state.minimizedIds.filter((id) => openSet.has(id));
  const nextFocus = state.focusOrder.filter((id) => openSet.has(id));
  const nextDock =
    nextMin.length > 0 ? state.dockOrder.filter((id) => openSet.has(id)) : [];

  let expChanged = false;
  /** @type {Record<string, boolean>} */
  const nextExp = {};
  for (const [k, v] of Object.entries(state.expandedOverrides)) {
    if (openSet.has(k)) {
      nextExp[k] = v;
    } else {
      expChanged = true;
    }
  }

  const unchanged =
    !expChanged &&
    nextMin.length === state.minimizedIds.length &&
    nextFocus.length === state.focusOrder.length &&
    nextDock.length === state.dockOrder.length;
  if (unchanged) return state;

  return {
    minimizedIds: nextMin,
    expandedOverrides: nextExp,
    dockOrder: nextDock,
    focusOrder: nextFocus
  };
}

/**
 * Dock appears whenever at least one currently open window is minimized.
 * @param {DesktopWindowState} state
 * @param {DesktopWindowDescriptor[]} openWindows
 */
export function shouldShowDesktopDock(state, openWindows) {
  const openSet = new Set(openWindows.map((w) => w.id));
  return state.minimizedIds.some((id) => openSet.has(id));
}

/**
 * Returns the top-most currently visible window descriptor for keyboard shortcuts
 * (Alt+M minimize, Alt+E expand/restore). Prefers visible overlay windows (following
 * focusOrder) and falls back to the browse sidebar when no overlay is visible.
 *
 * @param {DesktopWindowState} state
 * @param {DesktopWindowDescriptor[]} openWindows
 * @returns {DesktopWindowDescriptor | null}
 */
export function getTopActiveWindow(state, openWindows) {
  const visibleModals = openWindows.filter(
    (w) => !w.isSidebar && !isWindowMinimized(state, w.id)
  );
  if (visibleModals.length > 0) {
    /** @type {Map<string, DesktopWindowDescriptor>} */
    const byId = new Map(visibleModals.map((w) => [w.id, w]));
    for (let i = state.focusOrder.length - 1; i >= 0; i -= 1) {
      const hit = byId.get(state.focusOrder[i]);
      if (hit) return hit;
    }
    return visibleModals[visibleModals.length - 1];
  }
  const sidebar = openWindows.find(
    (w) => w.isSidebar && !isWindowMinimized(state, w.id)
  );
  return sidebar || null;
}

/**
 * Returns the ordered bottom-dock tab list:
 *  - Every currently minimized open window (including sidebar when minimized)
 *  - Every currently visible open modal window (so the user can 1-click toggle or
 *    switch between the active view and any docked view)
 *  - Plus the sidebar if it is expanded (taking full workspace width) while something else is minimized.
 *
 * @param {DesktopWindowState} state
 * @param {DesktopWindowDescriptor[]} openWindows
 */
export function getDesktopDockTabs(state, openWindows) {
  if (!shouldShowDesktopDock(state, openWindows)) return [];

  /** @type {Map<string, DesktopWindowDescriptor>} */
  const byId = new Map();
  for (const w of openWindows) {
    byId.set(w.id, w);
  }

  const visibleModalIds = openWindows
    .filter((w) => !w.isSidebar && !isWindowMinimized(state, w.id))
    .map((w) => w.id);

  // Pick top-most visible modal according to focusOrder
  let activeModalId = '';
  for (let i = state.focusOrder.length - 1; i >= 0; i -= 1) {
    if (visibleModalIds.includes(state.focusOrder[i])) {
      activeModalId = state.focusOrder[i];
      break;
    }
  }
  if (!activeModalId && visibleModalIds.length > 0) {
    activeModalId = visibleModalIds[visibleModalIds.length - 1];
  }

  /** @type {string[]} */
  const orderedIds = [];
  for (const id of state.dockOrder) {
    const desc = byId.get(id);
    if (!desc) continue;
    const min = isWindowMinimized(state, id);
    const exp = isWindowExpanded(state, id, Boolean(desc.defaultExpanded));
    if (min || !desc.isSidebar || exp) {
      orderedIds.push(id);
    }
  }
  for (const w of openWindows) {
    if (orderedIds.includes(w.id)) continue;
    const min = isWindowMinimized(state, w.id);
    if (min || !w.isSidebar) {
      orderedIds.push(w.id);
    }
  }

  return orderedIds.map((id) => {
    const desc = /** @type {DesktopWindowDescriptor} */ (byId.get(id));
    const minimized = isWindowMinimized(state, id);
    const expanded = isWindowExpanded(state, id, Boolean(desc.defaultExpanded));
    const isActive = !minimized && (!desc.isSidebar ? id === activeModalId : !activeModalId && expanded);
    return {
      ...desc,
      isMinimized: minimized,
      isExpanded: expanded,
      isActive
    };
  });
}

/**
 * Returns true if any map-blocking modal is currently open AND NOT minimized.
 * Keeps the 3D map live & interactive when all open views are docked to the bottom.
 *
 * @param {DesktopWindowState} state
 * @param {DesktopWindowDescriptor[]} openWindows
 */
export function hasVisibleBlockingModal(state, openWindows) {
  return openWindows.some(
    (w) => Boolean(w.blocksMap) && !isWindowMinimized(state, w.id)
  );
}

/**
 * Compute click transition when a user clicks a tab in the bottom dock bar.
 *  - Clicking a minimized modal restores it and auto-docks other visible modals.
 *  - Clicking the minimized sidebar restores it and auto-docks visible modals so the sidebar is visible.
 *  - Clicking an already-visible modal minimizes it down to the dock (classic taskbar toggle).
 *
 * @param {DesktopWindowState} state
 * @param {string} id
 * @param {DesktopWindowDescriptor[]} openWindows
 * @returns {DesktopWindowState}
 */
export function toggleDockTab(state, id, openWindows) {
  const desc = openWindows.find((w) => w.id === id);
  if (!desc) return state;

  const minimized = isWindowMinimized(state, id);
  const visibleModalIds = openWindows
    .filter((w) => !w.isSidebar && !isWindowMinimized(state, w.id))
    .map((w) => w.id);

  if (minimized) {
    return restoreWindow(state, id, { dockOtherIds: visibleModalIds });
  }
  return minimizeWindow(state, id);
}
