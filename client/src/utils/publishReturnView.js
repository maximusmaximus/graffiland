/**
 * Captures and describes the exact view the user was in before entering the Publishing view
 * so returning from Publish always restores their prior mode & active tool cleanly.
 */

const DRAWING_TOOL_IDS = new Set(['brush', 'pencil', 'stack', 'erase']);

/**
 * Returns true whenever AR calibration is actively running, needs restart, is transitioning
 * into WebXR 6-DoF, or its expanded/centered calibration card (including the 100% READY
 * Fullscreen AR upgrade prompt) is currently visible on screen — so the floating Done button
 * never renders on top of calibration UI.
 *
 * @param {{
 *   calibrationReady?: boolean,
 *   calibrationState?: string | null,
 *   mappingRestartPrompt?: any,
 *   calibrationLoss?: any,
 *   showWebXrPreCalPrompt?: boolean,
 *   webxrActive?: boolean,
 *   webxrStarting?: boolean,
 *   scanBoxCollapsed?: boolean,
 *   sceneCoverageVisible?: boolean,
 *   dismissedReason?: string
 * }} [options]
 * @returns {boolean}
 */
export function isCalibrationBlockingDoneButton({
  calibrationReady = true,
  calibrationState = 'calibrated',
  mappingRestartPrompt = null,
  calibrationLoss = null,
  showWebXrPreCalPrompt = false,
  webxrActive = false,
  webxrStarting = false,
  scanBoxCollapsed = true,
  sceneCoverageVisible = true,
  dismissedReason = ''
} = {}) {
  const needsRestart = Boolean(
    mappingRestartPrompt || calibrationLoss || calibrationState === 'lost'
  );
  if (needsRestart) return true;
  if (webxrStarting) return true;

  const isCalibratingState = calibrationState === 'calibrating' || !calibrationReady;
  if (isCalibratingState && !dismissedReason) return true;

  if (sceneCoverageVisible) {
    if (showWebXrPreCalPrompt && !webxrActive) return true;
    if (!scanBoxCollapsed) return true;
  }

  return false;
}

/**
 * Returns whether the Done checkbox shortcut should appear next to the drawing/painting controls.
 * Never appears while calibration is running or while the calibration card is expanded on screen.
 *
 * @param {{
 *   voxelsLength?: number,
 *   placedCatalogItem?: any,
 *   mode?: string,
 *   hasDoneHandler?: boolean,
 *   calibrationActive?: boolean
 * }} [options]
 * @returns {boolean}
 */
export function shouldShowDrawDoneCheckbox({
  voxelsLength = 0,
  placedCatalogItem = null,
  mode = 'draw',
  hasDoneHandler = false,
  calibrationActive = false
} = {}) {
  if (!hasDoneHandler) return false;
  if (calibrationActive) return false;
  if (mode === 'publish' || mode === 'transform') return false;
  return Number(voxelsLength) > 0 || Boolean(placedCatalogItem);
}

/**
 * Captures a serializable snapshot of the user's current view prior to opening Publish.
 *
 * @param {{
 *   mode?: string,
 *   tool?: string,
 *   activeKeyTool?: string,
 *   originModal?: string
 * }} [options]
 */
export function capturePublishReturnView({
  mode = 'draw',
  tool = 'brush',
  activeKeyTool = 'brush',
  originModal = ''
} = {}) {
  const cleanOrigin = String(originModal || '').trim().toLowerCase();
  const safeMode =
    mode === 'preview' || mode === 'transform' || mode === 'draw' ? mode : 'draw';
  const rawTool = String(tool || activeKeyTool || 'brush').trim().toLowerCase();
  const safeTool = DRAWING_TOOL_IDS.has(rawTool) ? rawTool : 'brush';
  const rawKey = String(activeKeyTool || safeTool).trim().toLowerCase();
  const safeKeyTool =
    rawKey && rawKey !== 'publish'
      ? rawKey
      : safeMode === 'preview'
      ? 'preview'
      : safeTool;

  return {
    mode: safeMode,
    tool: safeTool,
    activeKeyTool: safeKeyTool,
    originModal: cleanOrigin,
    label: formatPublishReturnLabel({
      mode: safeMode,
      tool: safeTool,
      originModal: cleanOrigin
    })
  };
}

/**
 * Returns concise, clear Back button copy describing the exact previous view.
 *
 * @param {{
 *   mode?: string,
 *   tool?: string,
 *   originModal?: string
 * }} [view]
 * @returns {string}
 */
export function formatPublishReturnLabel(view = null) {
  if (!view || typeof view !== 'object') return 'Back to Drawing';
  if (view.originModal === 'agent') return 'Back to Agent Prompt';
  if (view.mode === 'preview') return 'Back to Review';
  if (view.mode === 'transform') return 'Back to Scale & Place';
  switch (String(view.tool || '').toLowerCase()) {
    case 'brush':
      return 'Back to Painting';
    case 'pencil':
      return 'Back to Drawing';
    case 'stack':
      return 'Back to Stacking';
    case 'erase':
      return 'Back to Erasing';
    default:
      return 'Back to Drawing';
  }
}
