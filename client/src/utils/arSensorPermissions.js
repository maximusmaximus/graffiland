/**
 * Centralized AR sensor inventory and tool-visibility gate for Mobile AR Studio.
 *
 * Core rules:
 *  - Visitors see the walkthrough first (or can Skip to Map at any time without granting AR sensors).
 *  - No premature Camera/Motion/GPS permission popups fire behind the walkthrough or direct-link previews.
 *  - Drawing, painting, palette, and mode-switch tools stay HIDDEN until Camera + Motion permissions
 *    are active AND full AR space calibration succeeds (`calibrationReady === true`).
 *  - Location-bound Add-Item tools (Search/Place 3D Models, GPS AI Agent Prompt) stay HIDDEN until
 *    calibrated AND GPS Location permission is granted with a live fix.
 */

export const AR_WALKTHROUGH_SENSORS = [
  {
    id: 'camera',
    emoji: '📷',
    label: 'Rear Camera',
    reason: 'Scans real-world surfaces so 3D art locks solidly in place.'
  },
  {
    id: 'motion',
    emoji: '🧭',
    label: 'Motion & Gyroscope',
    reason: 'Tracks phone tilt, aiming, and 3D sweep angles as you paint.'
  },
  {
    id: 'compass',
    emoji: '🧲',
    label: 'Compass Heading',
    reason: 'Aligns virtual lands and shared art to true real-world direction.'
  },
  {
    id: 'location',
    emoji: '📍',
    label: 'High-Accuracy GPS',
    reason: 'Verifies which land you are standing in so you can place & mint art.'
  }
];

/**
 * Evaluates whether automatic background sensor startup should be deferred.
 *
 * @param {{
 *   isWelcomeOpen?: boolean,
 *   hasFullscreenOverlay?: boolean,
 *   isDirectLink?: boolean
 * }} [options]
 * @returns {boolean}
 */
export function shouldDeferAutoSensors({
  isWelcomeOpen = false,
  hasFullscreenOverlay = false,
  isDirectLink = false
} = {}) {
  return Boolean(isWelcomeOpen || hasFullscreenOverlay || isDirectLink);
}

/**
 * Computes strict tool visibility based on live sensor permissions and AR calibration state.
 * Tools a user does not yet have permission/calibration for MUST remain hidden.
 *
 * @param {{
 *   cameraReady?: boolean,
 *   cameraPermission?: string,
 *   motionReady?: boolean,
 *   motionPermission?: string,
 *   needsGyroTap?: boolean,
 *   locationReady?: boolean,
 *   locationPermission?: string,
 *   calibrationReady?: boolean
 * }} [state]
 */
export function evaluateMobileArToolAccess({
  cameraReady = false,
  cameraPermission = 'prompt',
  motionReady = false,
  motionPermission = 'prompt',
  needsGyroTap = false,
  locationReady = false,
  locationPermission = 'prompt',
  calibrationReady = false
} = {}) {
  const cameraDenied = cameraPermission === 'denied';
  const motionDenied = motionPermission === 'denied';
  const locationDenied = locationPermission === 'denied';

  const hasCameraPermission = Boolean(cameraReady && !cameraDenied);
  const hasMotionPermission = Boolean(motionReady && !needsGyroTap && !motionDenied);
  const hasLocationPermission = Boolean(locationReady && !locationDenied);

  const canShowDrawTools = Boolean(hasCameraPermission && hasMotionPermission && calibrationReady);
  const canShowAddItemTools = Boolean(canShowDrawTools && hasLocationPermission);

  const missingPermissions = [];
  if (!hasCameraPermission) missingPermissions.push('camera');
  if (!hasMotionPermission) missingPermissions.push('motion');
  if (!calibrationReady) missingPermissions.push('calibration');
  if (!hasLocationPermission) missingPermissions.push('location');

  return {
    canShowDrawTools,
    canShowAddItemTools,
    canShowMap: true,
    hasCameraPermission,
    hasMotionPermission,
    hasLocationPermission,
    cameraDenied,
    motionDenied,
    locationDenied,
    needsSensorActivation: !hasCameraPermission || !hasMotionPermission,
    missingPermissions
  };
}
