import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef, useState } from 'react';
import XeroIcon from './XeroIcon.jsx';
import {
  getDesktopDockTabs,
  getTopActiveWindow,
  isWindowExpanded,
  isWindowMinimized,
  shouldShowDesktopDock
} from '../utils/desktopWindowState.js';

const DesktopWindowManagerContext = createContext(null);
const DesktopWindowSlotContext = createContext(null);

const HEADER_DBLCLICK_SELECTOR =
  '.modal-header, .gov-header, .plot-visit-header-top, .desktop-snapshot-modal-head, .notif-header, .desktop-nearby-header';

const INTERACTIVE_HEADER_SELECTOR =
  'button, a, input, select, textarea, label, [role="button"], [role="tab"], [contenteditable="true"], .info-tip-wrap, .desktop-win-controls';

export function isInteractiveHeaderTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  return Boolean(target.closest(INTERACTIVE_HEADER_SELECTOR));
}

export function isWindowHeaderDoubleClickTarget(target) {
  if (!target || typeof target.closest !== 'function') return false;
  if (isInteractiveHeaderTarget(target)) return false;
  return Boolean(target.closest(HEADER_DBLCLICK_SELECTOR));
}

function isEditableKeyTarget(target) {
  if (!target) return false;
  const tag = String(target.tagName || '').toUpperCase();
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (target.isContentEditable) return true;
  if (typeof target.closest === 'function' && target.closest('[contenteditable="true"]')) {
    return true;
  }
  return false;
}

export function clearTextSelectionSafely() {
  if (typeof window === 'undefined' || typeof window.getSelection !== 'function') return;
  try {
    window.getSelection()?.removeAllRanges?.();
  } catch {
    // ignore in restricted environments
  }
}

export function scheduleViewportResizeEvent() {
  if (typeof window === 'undefined') return;
  const fire = () => {
    try {
      window.dispatchEvent(new window.Event('resize'));
    } catch {
      // ignore in restricted environments
    }
  };
  if (typeof window.requestAnimationFrame === 'function') {
    window.requestAnimationFrame(() => window.requestAnimationFrame(fire));
  } else {
    window.setTimeout(fire, 0);
  }
}

export function useDesktopWindowManager() {
  return useContext(DesktopWindowManagerContext);
}

export function useDesktopWindow() {
  return useContext(DesktopWindowSlotContext);
}

/**
 * Provides desktop window state, global Alt+M / Alt+E keyboard shortcuts,
 * and actions to all wrapped views and the bottom dock bar.
 */
export function DesktopWindowProvider({
  state,
  openWindows,
  onMinimize,
  onRestore,
  onToggleExpand,
  onSetExpanded,
  onToggleDockTab,
  onReorderDockTabs,
  onCloseAllDockedModals,
  children
}) {
  const dockVisible = useMemo(
    () => shouldShowDesktopDock(state, openWindows),
    [state, openWindows]
  );

  const dockTabs = useMemo(
    () => getDesktopDockTabs(state, openWindows),
    [state, openWindows]
  );

  const latestRef = useRef({
    state,
    openWindows,
    onMinimize,
    onToggleExpand
  });
  latestRef.current = { state, openWindows, onMinimize, onToggleExpand };

  // Desktop-only keyboard shortcuts: Alt+M minimizes active view, Alt+E toggles expand/restore.
  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const onKeyDown = (e) => {
      if (e.defaultPrevented || e.repeat) return;
      if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return;
      if (isEditableKeyTarget(e.target)) return;

      const key = String(e.key || '').toLowerCase();
      const code = String(e.code || '');
      const isMinimizeKey = key === 'm' || code === 'KeyM';
      const isExpandKey = key === 'e' || code === 'KeyE';
      if (!isMinimizeKey && !isExpandKey) return;

      const cur = latestRef.current;
      const targetWin = getTopActiveWindow(cur.state, cur.openWindows);
      if (!targetWin) return;

      e.preventDefault();
      e.stopPropagation();
      if (isMinimizeKey) {
        cur.onMinimize?.(targetWin.id);
      } else {
        cur.onToggleExpand?.(targetWin.id, Boolean(targetWin.defaultExpanded));
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, []);

  // Sync a root data attribute so portaled overlays (Snapshots, Notifications)
  // reserve bottom space automatically whenever the dock bar is visible.
  useEffect(() => {
    if (typeof document === 'undefined' || !document.documentElement) return undefined;
    if (dockVisible) {
      document.documentElement.setAttribute('data-desktop-dock-open', 'true');
    } else {
      document.documentElement.removeAttribute('data-desktop-dock-open');
    }
    return () => {
      document.documentElement.removeAttribute('data-desktop-dock-open');
    };
  }, [dockVisible]);

  const value = useMemo(
    () => ({
      state,
      openWindows,
      dockVisible,
      dockTabs,
      minimize: onMinimize,
      restore: onRestore,
      toggleExpand: onToggleExpand,
      setExpanded: onSetExpanded,
      toggleDockTab: onToggleDockTab,
      reorderDockTabs: onReorderDockTabs,
      closeAllDockedModals: onCloseAllDockedModals
    }),
    [
      state,
      openWindows,
      dockVisible,
      dockTabs,
      onMinimize,
      onRestore,
      onToggleExpand,
      onSetExpanded,
      onToggleDockTab,
      onReorderDockTabs,
      onCloseAllDockedModals
    ]
  );

  return (
    <DesktopWindowManagerContext.Provider value={value}>
      {children}
    </DesktopWindowManagerContext.Provider>
  );
}

/**
 * Wraps an individual desktop view so child components can call `useDesktopWindow()`
 * and render `<DesktopWindowControls />` in their top-left header without prop drilling.
 *
 * Also supports double-clicking the view header bar (non-interactive region) to toggle
 * expand/restore cleanly across all wrapped desktop views.
 */
export function DesktopWindowSlot({
  id,
  title,
  defaultExpanded = false,
  portaled = false,
  baseZIndex = null,
  isPlotOverlay = false,
  children
}) {
  const mgr = useDesktopWindowManager();
  const prevStateRef = useRef({ min: false, exp: Boolean(defaultExpanded) });

  const minimized = mgr ? isWindowMinimized(mgr.state, id) : false;
  const expanded = mgr ? isWindowExpanded(mgr.state, id, defaultExpanded) : Boolean(defaultExpanded);
  const compactFloating = Boolean(isPlotOverlay && defaultExpanded && !expanded);

  useEffect(() => {
    const prev = prevStateRef.current;
    if (prev.min !== minimized || prev.exp !== expanded) {
      prevStateRef.current = { min: minimized, exp: expanded };
      scheduleViewportResizeEvent();
    }
  }, [minimized, expanded]);

  const minimize = useCallback(() => {
    mgr?.minimize?.(id);
  }, [mgr, id]);

  const restore = useCallback(() => {
    mgr?.restore?.(id);
  }, [mgr, id]);

  const toggleExpand = useCallback(() => {
    mgr?.toggleExpand?.(id, defaultExpanded);
  }, [mgr, id, defaultExpanded]);

  const setExpanded = useCallback(
    (next) => {
      mgr?.setExpanded?.(id, Boolean(next));
    },
    [mgr, id]
  );

  const handleHeaderDoubleClick = useCallback(
    (e) => {
      if (!mgr || !isWindowHeaderDoubleClickTarget(e.target)) return;
      e.stopPropagation();
      clearTextSelectionSafely();
      toggleExpand();
    },
    [mgr, toggleExpand]
  );

  const slotCtx = useMemo(
    () =>
      mgr
        ? {
            id,
            title: title || 'View',
            isMinimized: minimized,
            isExpanded: expanded,
            defaultExpanded: Boolean(defaultExpanded),
            dockVisible: mgr.dockVisible,
            minimize,
            restore,
            toggleExpand,
            setExpanded,
            handleHeaderDoubleClick
          }
        : null,
    [
      mgr,
      id,
      title,
      minimized,
      expanded,
      defaultExpanded,
      minimize,
      restore,
      toggleExpand,
      setExpanded,
      handleHeaderDoubleClick
    ]
  );

  if (!mgr || portaled) {
    return (
      <DesktopWindowSlotContext.Provider value={slotCtx}>
        {portaled && mgr ? (
          <div className="desktop-win-portal-bridge" onDoubleClick={handleHeaderDoubleClick}>
            {children}
          </div>
        ) : (
          children
        )}
      </DesktopWindowSlotContext.Provider>
    );
  }

  const focusIdx = mgr.state.focusOrder.indexOf(id);
  const resolvedZ =
    baseZIndex != null
      ? baseZIndex + (focusIdx >= 0 ? focusIdx : 0)
      : focusIdx >= 0
      ? 2100 + focusIdx * 12
      : undefined;

  return (
    <DesktopWindowSlotContext.Provider value={slotCtx}>
      <div
        className={`desktop-win-slot ${minimized ? 'is-minimized' : ''} ${
          expanded ? 'is-expanded' : ''
        } ${compactFloating ? 'is-compact-floating' : ''}`.trim()}
        data-desktop-window-id={id}
        data-window-minimized={minimized ? 'true' : 'false'}
        data-window-expanded={expanded ? 'true' : 'false'}
        style={resolvedZ != null ? { '--desktop-win-z': String(resolvedZ) } : undefined}
        onDoubleClick={handleHeaderDoubleClick}
      >
        {children}
      </div>
    </DesktopWindowSlotContext.Provider>
  );
}

function MinimizeIconSvg({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="desktop-win-icon-svg"
    >
      <path
        d="M3.25 10.5H12.75"
        stroke="currentColor"
        strokeWidth="2"
        strokeLinecap="round"
      />
    </svg>
  );
}

function ExpandIconSvg({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="desktop-win-icon-svg"
    >
      <path
        d="M9.5 3H13V6.5M13 3L8.8 7.2M6.5 13H3V9.5M3 13L7.2 8.8"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

function RestoreIconSvg({ size = 14 }) {
  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 16 16"
      fill="none"
      aria-hidden="true"
      className="desktop-win-icon-svg"
    >
      <path
        d="M12.5 6.5H9.5V3.5M9.5 6.5L13.2 2.8M3.5 9.5H6.5V12.5M6.5 9.5L2.8 13.2"
        stroke="currentColor"
        strokeWidth="1.8"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
    </svg>
  );
}

/**
 * Top-left desktop window controls: Minimize (dock to bottom) + Expand/Restore.
 * Renders null automatically when outside a DesktopWindowSlot (e.g., on mobile),
 * unless explicit override callbacks are provided.
 */
export function DesktopWindowControls({
  viewLabel = '',
  compact = false,
  className = '',
  showMinimize = true,
  showExpand = true,
  minimizeTestId,
  expandTestId,
  onMinimizeOverride,
  onToggleExpandOverride,
  isExpandedOverride
}) {
  const win = useDesktopWindow();
  const hasMinimize = showMinimize && Boolean(onMinimizeOverride || win?.minimize);
  const hasExpand = showExpand && Boolean(onToggleExpandOverride || win?.toggleExpand);

  if (!hasMinimize && !hasExpand) return null;

  const label = String(viewLabel || win?.title || 'view').trim();
  const expanded =
    typeof isExpandedOverride === 'boolean' ? isExpandedOverride : Boolean(win?.isExpanded);
  const winId = win?.id || 'view';
  const iconSize = compact ? 13 : 14;

  const handleMinimize = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onMinimizeOverride) onMinimizeOverride();
    else win?.minimize?.();
  };

  const handleToggleExpand = (e) => {
    e.preventDefault();
    e.stopPropagation();
    if (onToggleExpandOverride) onToggleExpandOverride();
    else win?.toggleExpand?.();
  };

  return (
    <div
      className={`desktop-win-controls ${compact ? 'is-compact' : ''} ${className}`.trim()}
      data-testid={`desktop-win-controls-${winId}`}
      onClick={(e) => e.stopPropagation()}
      onDoubleClick={(e) => e.stopPropagation()}
    >
      {hasMinimize && (
        <button
          type="button"
          className="btn desktop-win-btn is-minimize"
          data-testid={minimizeTestId || `desktop-win-minimize-${winId}`}
          aria-label={`Minimize ${label} to bottom dock`}
          title={`Minimize ${label} to bottom dock (Alt+M)`}
          onClick={handleMinimize}
        >
          <MinimizeIconSvg size={iconSize} />
        </button>
      )}
      {hasExpand && (
        <button
          type="button"
          className={`btn desktop-win-btn is-expand ${expanded ? 'is-active' : ''}`.trim()}
          data-testid={expandTestId || `desktop-win-expand-${winId}`}
          aria-pressed={expanded}
          aria-label={expanded ? `Restore compact ${label} window` : `Expand ${label} view`}
          title={
            expanded
              ? 'Restore compact window (Alt+E or double-click header)'
              : 'Expand view (Alt+E or double-click header)'
          }
          onClick={handleToggleExpand}
        >
          {expanded ? <RestoreIconSvg size={iconSize} /> : <ExpandIconSvg size={iconSize} />}
        </button>
      )}
    </div>
  );
}

function formatDockBadge(tab) {
  if (tab.badgeText) return String(tab.badgeText);
  const n = Number(tab.badgeCount || 0);
  if (!Number.isFinite(n) || n <= 0) return '';
  return n > 99 ? '99+' : String(Math.floor(n));
}

/**
 * Sleek taskbar docked along the bottom edge of the desktop page whenever ≥1 view
 * is minimized. Shows all docked tabs + the active open view for 1-click switching,
 * live badge counts, and drag-and-drop (plus Alt+Arrow) tab reordering.
 */
export function DesktopWindowDock() {
  const mgr = useDesktopWindowManager();
  const [draggedId, setDraggedId] = useState('');
  const [dropIndicator, setDropIndicator] = useState({ id: '', side: 'before' });

  const clearDragState = useCallback(() => {
    setDraggedId('');
    setDropIndicator({ id: '', side: 'before' });
  }, []);

  if (!mgr || !mgr.dockVisible || mgr.dockTabs.length === 0) return null;

  const tabs = mgr.dockTabs;
  const tabIds = tabs.map((t) => t.id);
  const canReorder = tabs.length > 1 && typeof mgr.reorderDockTabs === 'function';
  const closableDockedCount = tabs.filter((t) => t.canClose && t.isMinimized).length;
  const minimizedCount = tabs.filter((t) => t.isMinimized).length;

  return (
    <nav
      className="desktop-window-dock"
      data-testid="desktop-window-dock"
      aria-label="Docked desktop views"
      onClick={(e) => e.stopPropagation()}
      onPointerDown={(e) => e.stopPropagation()}
    >
      <div className="desktop-window-dock-inner">
        <span
          className="desktop-window-dock-badge"
          aria-hidden="true"
          title="Docked views — Alt+M minimize · Alt+E expand · Drag tabs to reorder"
        >
          <span className="desktop-window-dock-dot" />
          <span>{minimizedCount} docked</span>
        </span>
        <div className="desktop-window-dock-tabs" role="list">
          {tabs.map((tab, idx) => {
            const badgeStr = formatDockBadge(tab);
            const badgeTone = tab.badgeTone || 'pink';
            const isDragging = draggedId === tab.id;
            const isDropBefore =
              draggedId &&
              draggedId !== tab.id &&
              dropIndicator.id === tab.id &&
              dropIndicator.side === 'before';
            const isDropAfter =
              draggedId &&
              draggedId !== tab.id &&
              dropIndicator.id === tab.id &&
              dropIndicator.side === 'after';

            return (
              <div
                key={tab.id}
                role="listitem"
                draggable={canReorder}
                className={`desktop-dock-tab ${tab.isActive ? 'is-active' : ''} ${
                  tab.isMinimized ? 'is-minimized' : ''
                } ${canReorder ? 'is-draggable' : ''} ${isDragging ? 'is-dragging' : ''} ${
                  isDropBefore ? 'is-drop-before' : ''
                } ${isDropAfter ? 'is-drop-after' : ''}`.trim()}
                data-testid={`desktop-dock-tab-${tab.id}`}
                data-dock-state={tab.isMinimized ? 'minimized' : tab.isActive ? 'active' : 'open'}
                onDragStart={(e) => {
                  if (!canReorder) return;
                  setDraggedId(tab.id);
                  try {
                    e.dataTransfer.effectAllowed = 'move';
                    e.dataTransfer.setData('text/plain', tab.id);
                  } catch {
                    // ignore in synthetic jsdom DragEvent
                  }
                }}
                onDragOver={(e) => {
                  if (!canReorder) return;
                  const activeDrag =
                    draggedId || e.dataTransfer?.getData?.('text/plain') || '';
                  if (activeDrag && activeDrag === tab.id) return;
                  e.preventDefault();
                  try {
                    if (e.dataTransfer) e.dataTransfer.dropEffect = 'move';
                  } catch {
                    // ignore
                  }
                  let side = 'before';
                  if (typeof e.currentTarget?.getBoundingClientRect === 'function') {
                    const rect = e.currentTarget.getBoundingClientRect();
                    if (rect.width > 0 && Number.isFinite(e.clientX) && e.clientX > 0) {
                      side = e.clientX >= rect.left + rect.width / 2 ? 'after' : 'before';
                    }
                  }
                  setDropIndicator((prev) =>
                    prev.id === tab.id && prev.side === side ? prev : { id: tab.id, side }
                  );
                }}
                onDragLeave={(e) => {
                  if (e.currentTarget?.contains?.(e.relatedTarget)) return;
                  setDropIndicator((prev) =>
                    prev.id === tab.id ? { id: '', side: 'before' } : prev
                  );
                }}
                onDrop={(e) => {
                  if (!canReorder) return;
                  e.preventDefault();
                  let sourceId = draggedId;
                  if (!sourceId) {
                    try {
                      sourceId = e.dataTransfer?.getData?.('text/plain') || '';
                    } catch {
                      sourceId = '';
                    }
                  }
                  const side =
                    dropIndicator.id === tab.id ? dropIndicator.side : 'auto';
                  clearDragState();
                  if (sourceId && sourceId !== tab.id) {
                    mgr.reorderDockTabs?.(sourceId, tab.id, tabIds, side);
                  }
                }}
                onDragEnd={clearDragState}
              >
                <button
                  type="button"
                  className="desktop-dock-tab-main"
                  data-testid={`desktop-dock-tab-btn-${tab.id}`}
                  aria-pressed={tab.isActive}
                  aria-label={
                    badgeStr
                      ? `${tab.title} (${tab.badgeLabel || badgeStr})`
                      : tab.title
                  }
                  title={
                    tab.isMinimized
                      ? `Restore ${tab.title}${canReorder ? ' · Drag or Alt+←/→ to reorder' : ''}`
                      : `Minimize ${tab.title} to bottom dock (Alt+M)`
                  }
                  onClick={() => mgr.toggleDockTab?.(tab.id)}
                  onKeyDown={(e) => {
                    if (!canReorder || !e.altKey) return;
                    if (e.key === 'ArrowLeft' && idx > 0) {
                      e.preventDefault();
                      e.stopPropagation();
                      mgr.reorderDockTabs?.(tab.id, tabs[idx - 1].id, tabIds, 'before');
                    } else if (e.key === 'ArrowRight' && idx < tabs.length - 1) {
                      e.preventDefault();
                      e.stopPropagation();
                      mgr.reorderDockTabs?.(tab.id, tabs[idx + 1].id, tabIds, 'after');
                    }
                  }}
                >
                  {tab.emoji && (
                    <span className="desktop-dock-tab-icon" aria-hidden="true">
                      <XeroIcon emoji={tab.emoji} size={14} />
                    </span>
                  )}
                  <span className="desktop-dock-tab-label">{tab.title}</span>
                  {badgeStr && (
                    <span
                      className={`desktop-dock-tab-badge is-${badgeTone}`}
                      data-testid={`desktop-dock-badge-${tab.id}`}
                      aria-hidden="true"
                    >
                      {badgeStr}
                    </span>
                  )}
                  {tab.isExpanded && !tab.isMinimized && (
                    <span className="desktop-dock-tab-pip" title="Expanded" aria-hidden="true">
                      ⤢
                    </span>
                  )}
                </button>
                {tab.canClose && typeof tab.onClose === 'function' && (
                  <button
                    type="button"
                    className="desktop-dock-tab-close"
                    data-testid={`desktop-dock-tab-close-${tab.id}`}
                    aria-label={`Close ${tab.title}`}
                    title={`Close ${tab.title}`}
                    onClick={(e) => {
                      e.stopPropagation();
                      tab.onClose();
                    }}
                  >
                    ✕
                  </button>
                )}
              </div>
            );
          })}
        </div>
        {closableDockedCount >= 2 && (
          <button
            type="button"
            className="desktop-dock-clear-btn"
            data-testid="desktop-dock-close-all-btn"
            title="Close all minimized views"
            onClick={() => mgr.closeAllDockedModals?.()}
          >
            Clear docked
          </button>
        )}
      </div>
    </nav>
  );
}
