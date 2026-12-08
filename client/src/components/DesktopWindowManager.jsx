import React, { createContext, useCallback, useContext, useEffect, useMemo, useRef } from 'react';
import XeroIcon from './XeroIcon.jsx';
import {
  getDesktopDockTabs,
  isWindowExpanded,
  isWindowMinimized,
  shouldShowDesktopDock
} from '../utils/desktopWindowState.js';

const DesktopWindowManagerContext = createContext(null);
const DesktopWindowSlotContext = createContext(null);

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
 * Provides desktop window state & actions to all wrapped views and the bottom dock bar.
 */
export function DesktopWindowProvider({
  state,
  openWindows,
  onMinimize,
  onRestore,
  onToggleExpand,
  onSetExpanded,
  onToggleDockTab,
  onMinimizeAllModals,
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

  // Sync a root data attribute so portaled modals (e.g. DesktopCameraSnapshotModal)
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
      minimizeAllModals: onMinimizeAllModals,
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
      onMinimizeAllModals,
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
 * When minimized, keeps children mounted (preserving form/tab/3D state) while hiding
 * the DOM slot completely (`display: none`). For portaled modals, set `portaled` so
 * the modal applies `is-desktop-win-minimized` / `is-desktop-win-expanded` directly.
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
            setExpanded
          }
        : null,
    [mgr, id, title, minimized, expanded, defaultExpanded, minimize, restore, toggleExpand, setExpanded]
  );

  if (!mgr || portaled) {
    return (
      <DesktopWindowSlotContext.Provider value={slotCtx}>
        {children}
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
 * unless `standalone` callbacks are explicitly provided.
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
    >
      {hasMinimize && (
        <button
          type="button"
          className="btn desktop-win-btn is-minimize"
          data-testid={minimizeTestId || `desktop-win-minimize-${winId}`}
          aria-label={`Minimize ${label} to bottom dock`}
          title={`Minimize ${label} to bottom dock`}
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
          title={expanded ? 'Restore compact window' : 'Expand view'}
          onClick={handleToggleExpand}
        >
          {expanded ? <RestoreIconSvg size={iconSize} /> : <ExpandIconSvg size={iconSize} />}
        </button>
      )}
    </div>
  );
}

/**
 * Sleek taskbar docked along the bottom edge of the desktop page whenever ≥1 view
 * is minimized. Shows all docked tabs + the active open view for 1-click switching.
 */
export function DesktopWindowDock() {
  const mgr = useDesktopWindowManager();
  if (!mgr || !mgr.dockVisible || mgr.dockTabs.length === 0) return null;

  const closableDockedCount = mgr.dockTabs.filter((t) => t.canClose && t.isMinimized).length;
  const minimizedCount = mgr.dockTabs.filter((t) => t.isMinimized).length;

  return (
    <nav
      className="desktop-window-dock"
      data-testid="desktop-window-dock"
      aria-label="Docked desktop views"
      onClick={(e) => e.stopPropagation()}
    >
      <div className="desktop-window-dock-inner">
        <span className="desktop-window-dock-badge" aria-hidden="true" title="Docked views">
          <span className="desktop-window-dock-dot" />
          <span>{minimizedCount} docked</span>
        </span>
        <div className="desktop-window-dock-tabs" role="list">
          {mgr.dockTabs.map((tab) => (
            <div
              key={tab.id}
              role="listitem"
              className={`desktop-dock-tab ${tab.isActive ? 'is-active' : ''} ${
                tab.isMinimized ? 'is-minimized' : ''
              }`.trim()}
              data-testid={`desktop-dock-tab-${tab.id}`}
              data-dock-state={tab.isMinimized ? 'minimized' : tab.isActive ? 'active' : 'open'}
            >
              <button
                type="button"
                className="desktop-dock-tab-main"
                data-testid={`desktop-dock-tab-btn-${tab.id}`}
                aria-pressed={tab.isActive}
                title={
                  tab.isMinimized
                    ? `Restore ${tab.title}`
                    : `Minimize ${tab.title} to bottom dock`
                }
                onClick={() => mgr.toggleDockTab?.(tab.id)}
              >
                {tab.emoji && (
                  <span className="desktop-dock-tab-icon" aria-hidden="true">
                    <XeroIcon emoji={tab.emoji} size={14} />
                  </span>
                )}
                <span className="desktop-dock-tab-label">{tab.title}</span>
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
          ))}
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
