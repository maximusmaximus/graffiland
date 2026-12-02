import * as THREE from 'three';
import { deviceOrientationToQuaternion } from '../components/VoxelEngine3D.js';

const _fwd = new THREE.Vector3();
const _quat = new THREE.Quaternion();

/**
 * Determines whether lightweight background calibration data collection should stay active
 * while a screen-covering view (Map, 3D Model Search, Land View, Drafts, Login, Info, Pair, etc.)
 * is open ahead of placing items anywhere in AR.
 *
 * @param {{
 *   hasFullscreenOverlay?: boolean,
 *   catalogSearchOpen?: boolean,
 *   draftsAgentOpen?: boolean,
 *   isWelcomeOpen?: boolean,
 *   mode?: string,
 *   sensorsDeferred?: boolean,
 *   documentHidden?: boolean,
 *   calibrationReady?: boolean,
 *   sceneOptimal?: boolean,
 *   orbKeyframeCount?: number,
 *   cameraFrames?: number
 * }} [params]
 */
export function shouldCollectOverlayCalibration({
  hasFullscreenOverlay = false,
  catalogSearchOpen = false,
  draftsAgentOpen = false,
  isWelcomeOpen = false,
  mode = 'draw',
  sensorsDeferred = false,
  documentHidden = false,
  calibrationReady = false,
  sceneOptimal = false,
  orbKeyframeCount = 0,
  cameraFrames = 0
} = {}) {
  if (documentHidden || sensorsDeferred) return false;
  if (mode === 'publish') return false;
  const coveringScreen = Boolean(
    hasFullscreenOverlay || catalogSearchOpen || draftsAgentOpen || isWelcomeOpen
  );
  if (!coveringScreen) return false;
  return Boolean(
    !calibrationReady ||
      !sceneOptimal ||
      Number(orbKeyframeCount || 0) < 3 ||
      Number(cameraFrames || 0) < 4
  );
}

/**
 * Extracts live camera forward yaw/pitch degrees directly from the sensor-fusion quaternion
 * or raw DeviceOrientation event without needing Three.js WebGL rendering to run.
 *
 * @param {{
 *   orientationFusion?: { initialized?: boolean, getCameraQuaternion?: Function } | null,
 *   rawOrientation?: { alpha?: number, beta?: number, gamma?: number } | null,
 *   yawOffsetDeg?: number,
 *   screenAngle?: number
 * }} [params]
 */
export function extractPoseFromSensors({
  orientationFusion = null,
  rawOrientation = null,
  yawOffsetDeg = 0,
  screenAngle = 0
} = {}) {
  let poseSource = 'none';
  if (orientationFusion?.initialized && typeof orientationFusion.getCameraQuaternion === 'function') {
    orientationFusion.getCameraQuaternion(_quat);
    poseSource = 'fused';
  } else if (
    rawOrientation &&
    Number.isFinite(Number(rawOrientation.alpha)) &&
    Number.isFinite(Number(rawOrientation.beta))
  ) {
    const q = deviceOrientationToQuaternion(
      Number(rawOrientation.alpha) - (Number(yawOffsetDeg) || 0),
      Number(rawOrientation.beta),
      Number(rawOrientation.gamma) || 0,
      Number(screenAngle) || 0
    );
    _quat.copy(q);
    poseSource = 'gyro';
  } else {
    return null;
  }

  _fwd.set(0, 0, -1).applyQuaternion(_quat);
  const yawDeg = (Math.atan2(_fwd.x, -_fwd.z) * 180) / Math.PI;
  const pitchDeg = (Math.asin(Math.max(-1, Math.min(1, _fwd.y))) * 180) / Math.PI;
  if (!Number.isFinite(yawDeg) || !Number.isFinite(pitchDeg)) return null;
  return { yawDeg, pitchDeg, poseSource };
}
