/**
 * Universal Spacebar Hand-Pan Controller for all SPRAY.LAND maps
 * (MapLibre GL 3D maps & Leaflet 2D maps).
 *
 * Holding Spacebar switches every active visible map into Hand Pan mode:
 * - Cursor immediately becomes the open hand (`grab`), and closed hand (`grabbing`) while dragging.
 * - Temporarily enables native map panning (`map.dragPan.enable()` / `map.dragging.enable()`)
 *   even when Draw Land, Orbit-around-draft, or gizmo controls are active.
 * - Passes clicks through floating pins/labels/markers while Spacebar is held so dragging
 *   anywhere on the map pans smoothly.
 * - Ignores typing inside text inputs, textareas, selects, and contentEditable fields, and
 *   never hijacks Spacebar when a non-map dialog modal is on top.
 */

const OVERLAY_DIALOG_SELECTOR =
  '[role="dialog"], .modal-backdrop, .plot-visit-overlay, .mobile-map-sheet';

const TEXT_INPUT_TYPES = new Set([
  '',
  'text',
  'search',
  'email',
  'password',
  'url',
  'tel',
  'number',
  'date',
  'time',
  'datetime-local',
  'month',
  'week'
]);

/**
 * @typedef {{
 *   id: string,
 *   getContainer: () => Element | null | undefined,
 *   getMap: () => any,
 *   kind: 'maplibre' | 'leaflet',
 *   shouldRestoreDisabled: () => boolean,
 *   onSpacePanChange?: ((active: boolean) => void) | null,
 *   onPanStart?: (() => void) | null,
 *   onPanEnd?: (() => void) | null,
 *   wasDisabledBeforeSpace?: boolean,
 *   appliedActive?: boolean,
 *   dragging?: boolean
 * }} RegisteredSpacePanMap
 */

/** @type {RegisteredSpacePanMap[]} */
const registeredPanMaps = [];

let nextPanSeq = 1;
let globalInstalled = false;
let spaceHeld = false;
/** @type {RegisteredSpacePanMap | null} */
let activePanRecord = null;
/** @type {(() => void) | null} */
let teardownGlobalListeners = null;

export function isSpaceKeyEvent(ev) {
  if (!ev) return false;
  return ev.code === 'Space' || ev.key === ' ' || ev.key === 'Spacebar';
}

export function isSpacebarTypingTarget(el) {
  if (!el || typeof el !== 'object') return false;
  const tag = String(el.tagName || '').toUpperCase();
  if (tag === 'TEXTAREA' || tag === 'SELECT') return true;
  if (tag === 'INPUT') {
    const inputType = String(el.type || '').trim().toLowerCase();
    return TEXT_INPUT_TYPES.has(inputType);
  }
  if (el.isContentEditable) return true;
  if (typeof el.closest === 'function') {
    const editableAncestor = el.closest('[contenteditable="true"], [contenteditable=""]');
    if (editableAncestor) return true;
  }
  return false;
}

function isElementVisible(el, win) {
  if (!el || el.isConnected === false) return false;
  if (el.getAttribute?.('aria-hidden') === 'true') return false;
  if (
    typeof el.closest === 'function' &&
    el.closest('.is-minimized, .is-desktop-win-minimized, [data-window-minimized="true"], [hidden]')
  ) {
    return false;
  }
  if (typeof win?.getComputedStyle === 'function') {
    try {
      const st = win.getComputedStyle(el);
      if (st?.display === 'none' || st?.visibility === 'hidden' || st?.opacity === '0') {
        return false;
      }
    } catch {
      // ignore detached element errors
    }
  }
  return true;
}

function findTopmostVisibleOverlay(doc, win) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return null;
  const overlays = Array.from(doc.querySelectorAll(OVERLAY_DIALOG_SELECTOR));
  for (let i = overlays.length - 1; i >= 0; i -= 1) {
    const ov = overlays[i];
    if (isElementVisible(ov, win)) {
      return ov;
    }
  }
  return null;
}

export function getActiveSpacePanMaps(
  win = typeof window !== 'undefined' ? window : null,
  doc = typeof document !== 'undefined' ? document : null
) {
  if (registeredPanMaps.length === 0) return [];
  const visible = [];
  for (const rec of registeredPanMaps) {
    const container = rec.getContainer?.() || null;
    if (!container || !isElementVisible(container, win)) continue;
    visible.push({ rec, container });
  }
  if (visible.length === 0) return [];

  const topOverlay = findTopmostVisibleOverlay(doc, win);
  if (!topOverlay) {
    return visible.map((v) => v.rec);
  }
  // If a dialog/overlay is open on top, ONLY maps mounted inside that overlay are eligible.
  // If no map lives inside the open dialog (e.g. ProfileModal / UsernameOnboardingModal),
  // return [] so Spacebar works natively inside that dialog.
  return visible
    .filter(({ container }) => topOverlay === container || topOverlay.contains(container))
    .map((v) => v.rec);
}

function getPanElementsForRecord(rec) {
  const els = [];
  const container = rec.getContainer?.() || null;
  if (container) els.push(container);
  const map = rec.getMap?.() || null;
  if (rec.kind === 'maplibre' && map) {
    const canvasContainer = map.getCanvasContainer?.() || null;
    if (canvasContainer && canvasContainer !== container) els.push(canvasContainer);
  } else if (rec.kind === 'leaflet' && map) {
    const mapEl = map.getContainer?.() || null;
    if (mapEl && mapEl !== container) els.push(mapEl);
  }
  return els;
}

function setPanDomState(rec, mode) {
  const els = getPanElementsForRecord(rec);
  for (const el of els) {
    if (!el?.classList) continue;
    if (mode === 'dragging') {
      el.classList.add('is-space-pan-ready', 'is-space-pan-dragging');
      el.setAttribute?.('data-space-pan', 'dragging');
    } else if (mode === 'ready') {
      el.classList.add('is-space-pan-ready');
      el.classList.remove('is-space-pan-dragging');
      el.setAttribute?.('data-space-pan', 'ready');
    } else {
      el.classList.remove('is-space-pan-ready', 'is-space-pan-dragging');
      el.removeAttribute?.('data-space-pan');
    }
  }
}

function enableNativeMapPan(rec) {
  const map = rec.getMap?.() || null;
  if (!map) return;
  try {
    if (rec.kind === 'maplibre') {
      if (map.dragPan) {
        if (!rec.appliedActive) {
          rec.wasDisabledBeforeSpace =
            typeof map.dragPan.isEnabled === 'function' ? !map.dragPan.isEnabled() : false;
        }
        map.dragPan.enable?.();
      }
    } else if (rec.kind === 'leaflet') {
      if (map.dragging) {
        if (!rec.appliedActive) {
          rec.wasDisabledBeforeSpace =
            typeof map.dragging.enabled === 'function' ? !map.dragging.enabled() : false;
        }
        map.dragging.enable?.();
      }
    }
  } catch {
    // ignore map teardown races
  }
}

function restoreNativeMapPan(rec) {
  const map = rec.getMap?.() || null;
  const shouldDisable = Boolean(rec.shouldRestoreDisabled?.() || rec.wasDisabledBeforeSpace);
  rec.wasDisabledBeforeSpace = false;
  if (!map) return;
  try {
    if (rec.kind === 'maplibre' && map.dragPan) {
      if (shouldDisable) map.dragPan.disable?.();
      else map.dragPan.enable?.();
    } else if (rec.kind === 'leaflet' && map.dragging) {
      if (shouldDisable) map.dragging.disable?.();
      else map.dragging.enable?.();
    }
  } catch {
    // ignore map teardown races
  }
}

function activateRecord(rec) {
  if (rec.appliedActive) {
    enableNativeMapPan(rec);
    setPanDomState(rec, rec.dragging ? 'dragging' : 'ready');
    return;
  }
  rec.appliedActive = true;
  enableNativeMapPan(rec);
  setPanDomState(rec, rec.dragging ? 'dragging' : 'ready');
  rec.onSpacePanChange?.(true);
}

function deactivateRecord(rec, { force = false } = {}) {
  if (!rec.appliedActive && !rec.dragging) return;
  if (rec.dragging && !force) {
    // Keep panning smoothly until pointerup if user released Spacebar mid-drag
    return;
  }
  const wasDragging = Boolean(rec.dragging);
  rec.dragging = false;
  rec.appliedActive = false;
  if (activePanRecord === rec) {
    activePanRecord = null;
  }
  setPanDomState(rec, 'off');
  restoreNativeMapPan(rec);
  if (wasDragging) {
    rec.onPanEnd?.();
  }
  rec.onSpacePanChange?.(false);
}

function findRecordForTarget(target, win, doc) {
  if (!target) return null;
  const active = getActiveSpacePanMaps(win, doc);
  for (let i = active.length - 1; i >= 0; i -= 1) {
    const rec = active[i];
    const container = rec.getContainer?.() || null;
    if (container && (container === target || container.contains?.(target))) {
      return rec;
    }
  }
  return null;
}

function ensureGlobalListeners() {
  if (globalInstalled || typeof window === 'undefined' || typeof document === 'undefined') return;
  globalInstalled = true;
  const win = window;
  const doc = document;

  const onKeyDown = (ev) => {
    if (!isSpaceKeyEvent(ev)) return;
    if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
    if (isSpacebarTypingTarget(ev.target) || isSpacebarTypingTarget(doc.activeElement)) return;

    const activeMaps = getActiveSpacePanMaps(win, doc);
    if (activeMaps.length === 0) return;

    ev.preventDefault();
    if (!spaceHeld) {
      spaceHeld = true;
    }
    for (const rec of activeMaps) {
      activateRecord(rec);
    }
  };

  const releaseAllSpacePan = ({ force = false } = {}) => {
    if (!spaceHeld && !activePanRecord && !registeredPanMaps.some((r) => r.appliedActive)) return;
    spaceHeld = false;
    for (const rec of [...registeredPanMaps]) {
      deactivateRecord(rec, { force });
    }
  };

  const onKeyUp = (ev) => {
    if (!isSpaceKeyEvent(ev)) return;
    if (!spaceHeld && !registeredPanMaps.some((r) => r.appliedActive)) return;
    ev.preventDefault();
    releaseAllSpacePan({ force: false });
  };

  const onPointerDownCapture = (ev) => {
    if (!spaceHeld || ev.button !== 0) return;
    if (isSpacebarTypingTarget(ev.target)) return;
    const rec = findRecordForTarget(ev.target, win, doc);
    if (!rec) return;
    // Ignore UI controls inside the map (zoom buttons, search box, etc.)
    if (
      ev.target?.closest?.(
        '.map3d-ui-stop, .maplibregl-ctrl, .leaflet-control-container, .map-compact-fab-row, .land-preview-mode-group, .land-preview-compass-group'
      )
    ) {
      return;
    }
    activateRecord(rec);
    rec.dragging = true;
    activePanRecord = rec;
    setPanDomState(rec, 'dragging');
    rec.onPanStart?.();
  };

  const finishActiveDrag = () => {
    const rec = activePanRecord;
    if (!rec) return;
    activePanRecord = null;
    rec.dragging = false;
    rec.onPanEnd?.();
    if (spaceHeld) {
      setPanDomState(rec, 'ready');
    } else {
      deactivateRecord(rec, { force: true });
    }
  };

  const onBlur = () => {
    releaseAllSpacePan({ force: true });
  };

  const onVisibilityChange = () => {
    if (doc.visibilityState === 'hidden') {
      releaseAllSpacePan({ force: true });
    }
  };

  win.addEventListener('keydown', onKeyDown, true);
  win.addEventListener('keyup', onKeyUp, true);
  doc.addEventListener('pointerdown', onPointerDownCapture, true);
  win.addEventListener('pointerup', finishActiveDrag, true);
  win.addEventListener('pointercancel', finishActiveDrag, true);
  win.addEventListener('mouseup', finishActiveDrag, true);
  win.addEventListener('blur', onBlur);
  doc.addEventListener('visibilitychange', onVisibilityChange);

  teardownGlobalListeners = () => {
    win.removeEventListener('keydown', onKeyDown, true);
    win.removeEventListener('keyup', onKeyUp, true);
    doc.removeEventListener('pointerdown', onPointerDownCapture, true);
    win.removeEventListener('pointerup', finishActiveDrag, true);
    win.removeEventListener('pointercancel', finishActiveDrag, true);
    win.removeEventListener('mouseup', finishActiveDrag, true);
    win.removeEventListener('blur', onBlur);
    doc.removeEventListener('visibilitychange', onVisibilityChange);
    globalInstalled = false;
    teardownGlobalListeners = null;
  };
}

/**
 * Registers a mounted MapLibre or Leaflet map for universal Spacebar Hand-Pan.
 * Returns an unregister cleanup function.
 */
export function registerSpacebarMapPan({
  id = '',
  getContainer,
  getMap,
  kind = 'maplibre',
  shouldRestoreDisabled = () => false,
  onSpacePanChange = null,
  onPanStart = null,
  onPanEnd = null
}) {
  if (typeof getContainer !== 'function' || typeof getMap !== 'function') {
    return () => {};
  }
  /** @type {RegisteredSpacePanMap} */
  const record = {
    id: id || `space-pan-map-${nextPanSeq++}`,
    getContainer,
    getMap,
    kind: kind === 'leaflet' ? 'leaflet' : 'maplibre',
    shouldRestoreDisabled,
    onSpacePanChange,
    onPanStart,
    onPanEnd,
    wasDisabledBeforeSpace: false,
    appliedActive: false,
    dragging: false
  };
  registeredPanMaps.push(record);
  ensureGlobalListeners();

  // If user is already holding Spacebar when this map mounts, activate immediately
  if (spaceHeld) {
    const active = getActiveSpacePanMaps();
    if (active.includes(record)) {
      activateRecord(record);
    }
  }

  return () => {
    deactivateRecord(record, { force: true });
    const idx = registeredPanMaps.indexOf(record);
    if (idx >= 0) registeredPanMaps.splice(idx, 1);
    if (registeredPanMaps.length === 0) {
      spaceHeld = false;
      activePanRecord = null;
      teardownGlobalListeners?.();
    }
  };
}

export function isSpacePanHeld() {
  return spaceHeld;
}

export function isSpacePanDragging() {
  return Boolean(activePanRecord?.dragging);
}

export function getRegisteredSpacePanMapsCount() {
  return registeredPanMaps.length;
}

export function resetSpacebarMapPanForTest() {
  for (const rec of [...registeredPanMaps]) {
    deactivateRecord(rec, { force: true });
  }
  registeredPanMaps.length = 0;
  spaceHeld = false;
  activePanRecord = null;
  teardownGlobalListeners?.();
}
