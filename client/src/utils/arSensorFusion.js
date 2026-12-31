import * as THREE from 'three';
import { deviceOrientationToQuaternion } from '../components/VoxelEngine3D.js';
import { estimateMagneticDeclinationDeg } from './geomagneticDeclination.js';

const DEG2RAD = Math.PI / 180;
const RAD2DEG = 180 / Math.PI;
const METERS_PER_DEG_LAT = 111320;

// Basis transform from W3C Earth ENU (+X East, +Y North, +Z Up) to Three.js World (+X East, +Y Up, -Z North):
// Rotation of -90 degrees around +X maps (x, y, z) -> (x, z, -y).
const Q_W3C_EARTH_TO_THREE = new THREE.Quaternion(-Math.SQRT1_2, 0, 0, Math.SQRT1_2);
const UP_AXIS = new THREE.Vector3(0, 1, 0);
const Z_AXIS = new THREE.Vector3(0, 0, 1);

const _tmpQ1 = new THREE.Quaternion();
const _tmpQ2 = new THREE.Quaternion();
const _tmpQ3 = new THREE.Quaternion();
const _tmpQ4 = new THREE.Quaternion();
const _tmpFwd = new THREE.Vector3();
const _tmpUp = new THREE.Vector3();
const _tmpRight = new THREE.Vector3();
const _tmpGravLocal = new THREE.Vector3();
const _tmpGravWorld = new THREE.Vector3();
const _tmpAxis = new THREE.Vector3();
const _tmpGyroVec = new THREE.Vector3();
const _tmpGyroQ = new THREE.Quaternion();

function wrapRadPi(rad) {
  let r = Number(rad) || 0;
  if (!Number.isFinite(r)) return 0;
  r = ((r + Math.PI) % (2 * Math.PI) + 2 * Math.PI) % (2 * Math.PI) - Math.PI;
  return r;
}

/**
 * Detects Chromium-family browsers (Android Chrome, Edge, Samsung Internet, Brave, Opera)
 * where Blink's `DeviceMotionEventPump::GetDataFromSharedMemory` passes raw hardware
 * `(gyro.x, gyro.y, gyro.z)` directly into `(rotationRate.alpha, beta, gamma)` instead of
 * the W3C `(alpha=z, beta=x, gamma=y)` mapping.
 *
 * @param {string} [userAgent]
 * @returns {boolean}
 */
export function detectChromiumRotationRateAxisOrder(
  userAgent = typeof navigator !== 'undefined' ? navigator.userAgent : ''
) {
  const ua = String(userAgent || '');
  if (!ua) return false;
  // iOS browsers (Safari, CriOS, FxiOS, EdgiOS) all use WebKit's W3C-ordered DeviceMotionEvent.
  if (/iPhone|iPad|iPod|CriOS|FxiOS|EdgiOS/i.test(ua)) return false;
  if (/Firefox|Fennec/i.test(ua)) return false;
  return /Chrome\/|Chromium\/|EdgA?\/|SamsungBrowser\/|OPR\//i.test(ua);
}

/**
 * Extracts angular velocity vector `(wx, wy, wz)` in camera/device local radians/sec
 * (`+X` screen right, `+Y` screen up, `+Z` out of screen) from `DeviceMotionEvent.rotationRate`,
 * accounting for Chromium's `(alpha=x, beta=y, gamma=z)` vs W3C `(alpha=z, beta=x, gamma=y)` order
 * and current screen rotation angle.
 */
export function extractDeviceMotionGyroRadPerSec(
  rotationRate,
  { chromiumAxisOrder = false, screenOrientDeg = 0, outVec = new THREE.Vector3() } = {}
) {
  if (
    !rotationRate ||
    !Number.isFinite(rotationRate.alpha) ||
    !Number.isFinite(rotationRate.beta) ||
    !Number.isFinite(rotationRate.gamma)
  ) {
    return outVec.set(0, 0, 0);
  }
  if (chromiumAxisOrder) {
    // Chromium Blink passes (gyro.x, gyro.y, gyro.z) as (alpha, beta, gamma) in deg/s
    outVec.set(
      rotationRate.alpha * DEG2RAD,
      rotationRate.beta * DEG2RAD,
      rotationRate.gamma * DEG2RAD
    );
  } else {
    // W3C / iOS Safari spec: beta around +X_dev, gamma around +Y_dev, alpha around +Z_dev
    outVec.set(
      rotationRate.beta * DEG2RAD,
      rotationRate.gamma * DEG2RAD,
      rotationRate.alpha * DEG2RAD
    );
  }
  if (screenOrientDeg) {
    _tmpQ3.setFromAxisAngle(Z_AXIS, (Number(screenOrientDeg) || 0) * DEG2RAD);
    outVec.applyQuaternion(_tmpQ3);
  }
  return outVec;
}

export function extractPitchRollDegFromQuat(quat) {
  if (!quat) return { pitchDeg: 0, rollDeg: 0 };
  _tmpFwd.set(0, 0, -1).applyQuaternion(quat);
  _tmpRight.set(1, 0, 0).applyQuaternion(quat);
  const pitchDeg = Math.asin(Math.max(-1, Math.min(1, _tmpFwd.y))) * RAD2DEG;
  const rollDeg = Math.asin(Math.max(-1, Math.min(1, _tmpRight.y))) * RAD2DEG;
  return { pitchDeg, rollDeg };
}

export function normalizeDeg360(deg) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return 0;
  return ((n % 360) + 360) % 360;
}

export function shortestSignedAngleDeg(targetDeg, currentDeg) {
  const a = Number(targetDeg);
  const b = Number(currentDeg);
  if (!Number.isFinite(a) || !Number.isFinite(b)) return 0;
  let d = ((a - b) % 360 + 540) % 360 - 180;
  if (d === -180) d = 180;
  return d;
}

/**
 * Converts a W3C `AbsoluteOrientationSensor.quaternion` (`[qx, qy, qz, qw]`) into
 * a Three.js True-North world camera Quaternion (`+X = East, +Y = Up, -Z = True North`),
 * accounting for screen rotation and local WMM magnetic declination.
 *
 * @param {number[] | Float32Array} sensorQuatArray
 * @param {number} [screenOrientDeg]
 * @param {number} [declinationDeg] Positive East, negative West
 * @param {THREE.Quaternion} [outQuat]
 * @returns {THREE.Quaternion}
 */
export function absoluteSensorQuatToThreeCameraQuat(
  sensorQuatArray,
  screenOrientDeg = 0,
  declinationDeg = 0,
  outQuat = new THREE.Quaternion()
) {
  if (!sensorQuatArray || sensorQuatArray.length < 4) {
    return outQuat.identity();
  }
  const [qx, qy, qz, qw] = sensorQuatArray;
  if (![qx, qy, qz, qw].every(Number.isFinite)) {
    return outQuat.identity();
  }

  _tmpQ1.set(qx, qy, qz, qw).normalize();
  // Positive East declination means Magnetic North lies +decl clockwise from True North,
  // which is -decl rotation around Three.js +Y (Up).
  _tmpQ2.setFromAxisAngle(UP_AXIS, -(Number(declinationDeg) || 0) * DEG2RAD);
  _tmpQ3.setFromAxisAngle(Z_AXIS, -(Number(screenOrientDeg) || 0) * DEG2RAD);

  outQuat.copy(_tmpQ2).multiply(Q_W3C_EARTH_TO_THREE).multiply(_tmpQ1).multiply(_tmpQ3).normalize();
  return outQuat;
}

/**
 * Converts a W3C `RelativeOrientationSensor.quaternion` (`[qx, qy, qz, qw]`, Android
 * `TYPE_GAME_ROTATION_VECTOR` — 200Hz hardware DSP gyro+accel with zero magnetometer)
 * into a gravity-leveled Three.js camera Quaternion (`+Y = Up`, arbitrary constant yaw origin).
 *
 * @param {number[] | Float32Array} sensorQuatArray
 * @param {number} [screenOrientDeg]
 * @param {THREE.Quaternion} [outQuat]
 * @returns {THREE.Quaternion}
 */
export function relativeSensorQuatToThreeCameraQuat(
  sensorQuatArray,
  screenOrientDeg = 0,
  outQuat = new THREE.Quaternion()
) {
  return absoluteSensorQuatToThreeCameraQuat(sensorQuatArray, screenOrientDeg, 0, outQuat);
}

/**
 * Extracts clockwise compass heading (0° = True North, 90° = East, 180° = South, 270° = West)
 * from a Three.js camera Quaternion in our True-North ENU world frame.
 * @param {THREE.Quaternion} quat
 * @returns {number}
 */
export function extractCameraHeadingDegFromQuat(quat) {
  if (!quat) return 0;
  _tmpFwd.set(0, 0, -1).applyQuaternion(quat);
  const horiz = Math.hypot(_tmpFwd.x, _tmpFwd.z);
  if (horiz > 0.12) {
    return normalizeDeg360(Math.atan2(_tmpFwd.x, -_tmpFwd.z) * RAD2DEG);
  }
  // Phone pointed nearly straight up or down: fall back to screen-up vector projected on ground
  _tmpUp.set(0, 1, 0).applyQuaternion(quat);
  const sign = _tmpFwd.y >= 0 ? -1 : 1;
  return normalizeDeg360(Math.atan2(_tmpUp.x * sign, -_tmpUp.z * sign) * RAD2DEG);
}

/**
 * Estimates a realistic Three.js PerspectiveCamera vertical FOV (degrees) matching
 * the live rear camera video stream & viewport aspect ratio (accounting for optical/digital zoom).
 *
 * @param {{
 *   videoTrack?: MediaStreamTrack | null,
 *   videoWidth?: number,
 *   videoHeight?: number,
 *   viewportWidth?: number,
 *   viewportHeight?: number
 * }} [options]
 * @returns {number}
 */
export function estimateCameraVerticalFovDeg({
  videoTrack = null,
  videoWidth = 0,
  videoHeight = 0,
  viewportWidth = 390,
  viewportHeight = 844
} = {}) {
  const settings =
    videoTrack && typeof videoTrack.getSettings === 'function' ? videoTrack.getSettings() || {} : {};
  const zoom = Number.isFinite(Number(settings.zoom)) && Number(settings.zoom) > 0.4
    ? Number(settings.zoom)
    : 1;

  const vpW = Math.max(1, Number(viewportWidth) || 390);
  const vpH = Math.max(1, Number(viewportHeight) || 844);
  const isPortrait = vpH >= vpW;

  // Typical rear wide smartphone camera (~26mm equiv): ~64-67° vertical FOV in portrait, ~50-54° in landscape.
  // If cover-cropping a 16:9 sensor in portrait, adjust slightly by viewport/sensor ratio.
  let baseFovDeg = isPortrait ? 65 : 53;
  const vW = Number(settings.width || videoWidth || 0);
  const vH = Number(settings.height || videoHeight || 0);
  if (vW > 0 && vH > 0) {
    const vpAspect = vpW / vpH;
    const vidAspect = vW / vH;
    if (isPortrait && vidAspect > vpAspect * 1.15) {
      // Sensor is wider than viewport: cover-crop retains full vertical sensor height
      baseFovDeg = 65;
    } else if (!isPortrait && vpAspect > vidAspect * 1.15) {
      // Viewport wider than sensor: vertical FOV narrows proportionally
      const cropScale = vidAspect / vpAspect;
      baseFovDeg = 2 * Math.atan(Math.tan((54 * DEG2RAD) / 2) * cropScale) * RAD2DEG;
    }
  }

  const zoomedFov = 2 * Math.atan(Math.tan((baseFovDeg * DEG2RAD) / 2) / zoom) * RAD2DEG;
  return Number(Math.max(34, Math.min(78, zoomedFov)).toFixed(1));
}

/**
 * Multi-sensor True-North AR orientation fusion engine:
 * - Android: W3C `RelativeOrientationSensor` (60Hz hardware `TYPE_GAME_ROTATION_VECTOR`
 *   gyro+accel quaternion, 100% magnetometer-free) + `AbsoluteOrientationSensor` (or
 *   `deviceorientation` relative + `deviceorientationabsolute` fallback) with WMM-2025
 *   declination so stationary lands & 3D models stay 1:1 world-locked through fast pans
 *   and heavy indoor magnetic interference.
 * - iOS Safari: Pure Earth-Y True-North yaw alignment over CoreMotion's gravity-leveled
 *   relative orientation (`alpha, beta, gamma`) + `webkitCompassHeading` weighted by
 *   `webkitCompassAccuracy` with magnetic spike & gradual-drift rejection.
 * - Safe fallback when only absolute orientation + `devicemotion` exist: corrects Chromium's
 *   `(alpha=x, beta=y, gamma=z)` rotationRate axis order and self-validates against pitch/roll
 *   and yaw correlation so dead or scrambled `devicemotion` streams can NEVER freeze AR tracking.
 * - Cross-checks persistent magnetometer bias against walking GPS course-over-ground.
 * - Applies True-North ORB visual yaw correction and user manual compass nudge cleanly.
 */
export class ArOrientationFusion {
  constructor({ chromiumRotationRateOrder = null } = {}) {
    this.quat = new THREE.Quaternion();
    this.gyroQuat = new THREE.Quaternion();
    this.relQuat = new THREE.Quaternion();
    this.initialized = false;
    this.gyroInitialized = false;
    this.relInitialized = false;
    this.source = 'none'; // 'absolute-sensor' | 'ios-compass-fused' | 'absolute-euler' | 'relative-gyro' | 'none'
    this.relSource = 'none'; // 'relative-sensor' | 'relative-euler' | 'ios-relative' | 'none'
    this.trueNorthLocked = false;
    this.declinationDeg = 0;
    this.headingAccuracyDeg = null;
    this.magneticInterference = false;
    this.interferenceUntilMs = 0;
    this.lastInterferenceReason = '';
    this.manualYawNudgeDeg = 0;
    this.orbYawCorrectionRad = 0;
    this.courseBiasDeg = 0;
    this.yawDriftLockActive = false;

    this.chromiumRotationRateOrder =
      typeof chromiumRotationRateOrder === 'boolean'
        ? chromiumRotationRateOrder
        : detectChromiumRotationRateAxisOrder();
    this.devicemotionGyroUntrusted = false;
    this.maxGyroRateSeenDegPerSec = 0;
    this.gyroValidationAnchor = null;

    this.lastAbsSensorTs = 0;
    this.lastRelSensorTs = 0;
    this.lastRelEulerTs = 0;
    this.lastMotionTs = 0;
    this.gyroMotionSampleCount = 0;
    this.lastGyroRateDegPerSec = 0;
    this.lastCompassHeadingDeg = null;
    this.lastCompassTs = 0;
    this.lastRelHeadingAtCompassDeg = null;
    this.prevRelQuat = null;
    this.relYawToTrueNorthRad = 0;
    this.relYawAligned = false;
    this.lastHeadingDeg = 0;
    this.cleanHeadingBeforeInterferenceDeg = null;
    this.compassDriftAnchor = null;
    this.interferenceRecoveryAnchor = null;
  }

  _hasActiveRelativeOrientation(nowMs = Date.now()) {
    if (!this.relInitialized) return false;
    if (this.relSource === 'relative-sensor') {
      return this.lastRelSensorTs > 0 && nowMs - this.lastRelSensorTs < 650;
    }
    if (this.relSource === 'relative-euler') {
      return this.lastRelEulerTs > 0 && nowMs - this.lastRelEulerTs < 650;
    }
    if (this.relSource === 'ios-relative') {
      return this.source === 'ios-compass-fused';
    }
    return false;
  }

  _hasActiveGyroStream(nowMs = Date.now()) {
    if (this._hasActiveRelativeOrientation(nowMs)) {
      return true;
    }
    return (
      !this.devicemotionGyroUntrusted &&
      this.gyroInitialized &&
      this.gyroMotionSampleCount >= 2 &&
      this.lastMotionTs > 0 &&
      nowMs - this.lastMotionTs < 400
    );
  }

  /**
   * Returns true when hardware relative orientation / gyro integration is actively holding
   * smooth 3D heading independent of transient compass / nearby-metal magnetic distortion.
   */
  hasGyroHeadingHold(nowMs = Date.now()) {
    return Boolean(this.initialized && this._hasActiveGyroStream(nowMs));
  }

  _composeRelWithTrueNorthYaw(relQuat, outQuat = this.quat) {
    this.relYawToTrueNorthRad = wrapRadPi(this.relYawToTrueNorthRad);
    _tmpQ2.setFromAxisAngle(UP_AXIS, this.relYawToTrueNorthRad);
    outQuat.copy(_tmpQ2).multiply(relQuat).normalize();
    return outQuat;
  }

  _preserveTargetPitchRollWithYaw(targetQ, targetHeadingDeg, desiredHeadingDeg, outQuat = this.quat) {
    const yawDiffDeg = shortestSignedAngleDeg(targetHeadingDeg, desiredHeadingDeg);
    _tmpQ2.setFromAxisAngle(UP_AXIS, yawDiffDeg * DEG2RAD);
    outQuat.copy(_tmpQ2).multiply(targetQ).normalize();
    return outQuat;
  }

  _syncGyroAnchor(targetHeading, nowMs) {
    if (!this.gyroInitialized) {
      this.gyroQuat.copy(this.relInitialized ? this.relQuat : this.quat);
      this.gyroInitialized = true;
    }
    const gyroDeg = extractCameraHeadingDegFromQuat(this.gyroQuat);
    this.compassDriftAnchor = {
      compassDeg: targetHeading,
      gyroDeg,
      ts: nowMs
    };
    this.interferenceRecoveryAnchor = null;
  }

  /**
   * Self-validates raw JS `devicemotion.rotationRate` integration when no hardware
   * `RelativeOrientationSensor` / `relative-euler` stream is active:
   * - If gravity-driven pitch/roll in `targetQ` changes > 8° while `rotationRate` has
   *   reported all zeros (< 0.5 deg/s), marks `devicemotion` gyro as dead/stubbed.
   * - If `rotationRate` reports vigorous motion (>= 12 deg/s) while `targetQ` yaws >= 16°,
   *   yet integrated `gyroQuat` yaw is zero, opposite-sign, or < 35% of `targetQ`'s yaw,
   *   marks `devicemotion` gyro as axis-mismatched and immediately reverts to direct
   *   hardware `targetQ` tracking so models can NEVER freeze and follow the camera.
   */
  _validateDevicemotionGyroAgainstTarget(targetQ, targetHeading, nowMs) {
    if (this.devicemotionGyroUntrusted || this._hasActiveRelativeOrientation(nowMs)) {
      return;
    }
    if (!this.gyroInitialized || this.gyroMotionSampleCount < 2) {
      return;
    }
    const { pitchDeg, rollDeg } = extractPitchRollDegFromQuat(targetQ);
    const gyroDeg = extractCameraHeadingDegFromQuat(this.gyroQuat);
    if (!this.gyroValidationAnchor || nowMs - this.gyroValidationAnchor.ts > 1500) {
      this.gyroValidationAnchor = {
        ts: nowMs,
        compassDeg: targetHeading,
        gyroDeg,
        pitchDeg,
        rollDeg,
        maxRateDegPerSec: this.lastGyroRateDegPerSec
      };
      return;
    }

    const anchor = this.gyroValidationAnchor;
    if (this.lastGyroRateDegPerSec > anchor.maxRateDegPerSec) {
      anchor.maxRateDegPerSec = this.lastGyroRateDegPerSec;
    }
    const elapsedMs = nowMs - anchor.ts;
    if (elapsedMs < 180) return;

    const pitchDelta = Math.abs(pitchDeg - anchor.pitchDeg);
    const rollDelta = Math.abs(rollDeg - anchor.rollDeg);
    const compassDelta = shortestSignedAngleDeg(targetHeading, anchor.compassDeg);
    const gyroDelta = shortestSignedAngleDeg(gyroDeg, anchor.gyroDeg);

    const deadZeroGyro =
      this.maxGyroRateSeenDegPerSec < 0.5 && (pitchDelta > 8 || rollDelta > 8);
    const axisScrambledGyro =
      anchor.maxRateDegPerSec >= 12 &&
      Math.abs(compassDelta) >= 16 &&
      (gyroDelta * compassDelta <= 0 || Math.abs(gyroDelta) < Math.abs(compassDelta) * 0.35);

    if (deadZeroGyro || axisScrambledGyro) {
      this.devicemotionGyroUntrusted = true;
      this.gyroValidationAnchor = null;
      if (this.magneticInterference) {
        this.magneticInterference = false;
        this.lastInterferenceReason = '';
        this.cleanHeadingBeforeInterferenceDeg = null;
        this.interferenceUntilMs = 0;
      }
      this.quat.copy(targetQ);
      this.gyroQuat.copy(targetQ);
      this._syncGyroAnchor(targetHeading, nowMs);
      return;
    }

    if (elapsedMs >= 900) {
      this.gyroValidationAnchor = {
        ts: nowMs,
        compassDeg: targetHeading,
        gyroDeg,
        pitchDeg,
        rollDeg,
        maxRateDegPerSec: this.lastGyroRateDegPerSec
      };
    }
  }

  /**
   * Evaluates cumulative compass-vs-gyro disagreement over a ~1.2s sliding window so
   * gradual creeping magnetic interference (e.g. +2°–5°/frame near steel/rebar/rails)
   * is caught even when single-frame jumps stay below the 22° spike threshold.
   */
  _evaluateCompassGyroAgreement(targetHeading, nowMs) {
    if (!this.gyroInitialized) {
      return { windowDriftDeg: 0, isGradualDrift: false, recoveryReady: true };
    }
    const gyroDeg = extractCameraHeadingDegFromQuat(this.gyroQuat);
    if (!this.compassDriftAnchor) {
      this.compassDriftAnchor = { compassDeg: targetHeading, gyroDeg, ts: nowMs };
      return { windowDriftDeg: 0, isGradualDrift: false, recoveryReady: true };
    }
    const compassDelta = shortestSignedAngleDeg(targetHeading, this.compassDriftAnchor.compassDeg);
    const gyroDelta = shortestSignedAngleDeg(gyroDeg, this.compassDriftAnchor.gyroDeg);
    const windowDriftDeg = Math.abs(shortestSignedAngleDeg(compassDelta, gyroDelta));
    const isGradualDrift = windowDriftDeg > 14;

    if (!this.magneticInterference && !isGradualDrift && nowMs - this.compassDriftAnchor.ts >= 1400) {
      this.compassDriftAnchor = { compassDeg: targetHeading, gyroDeg, ts: nowMs };
    }

    let recoveryReady = false;
    if (this.magneticInterference) {
      if (!this.interferenceRecoveryAnchor) {
        this.interferenceRecoveryAnchor = { compassDeg: targetHeading, gyroDeg, ts: nowMs };
      } else {
        const recCompassDelta = shortestSignedAngleDeg(
          targetHeading,
          this.interferenceRecoveryAnchor.compassDeg
        );
        const recGyroDelta = shortestSignedAngleDeg(
          gyroDeg,
          this.interferenceRecoveryAnchor.gyroDeg
        );
        const recDrift = Math.abs(shortestSignedAngleDeg(recCompassDelta, recGyroDelta));
        if (recDrift > 10) {
          this.interferenceRecoveryAnchor = { compassDeg: targetHeading, gyroDeg, ts: nowMs };
        } else if (nowMs - this.interferenceRecoveryAnchor.ts >= 1000) {
          recoveryReady = true;
        }
      }
    }
    return { windowDriftDeg, isGradualDrift, recoveryReady };
  }

  _enterMagneticInterference(nowMs, reason) {
    const wasActive = this.magneticInterference;
    if (!wasActive && this.initialized) {
      this.cleanHeadingBeforeInterferenceDeg = this.getTrueHeadingDeg();
    }
    this.magneticInterference = true;
    this.interferenceUntilMs = Math.max(this.interferenceUntilMs, nowMs + 5000);
    if (!wasActive || !this.lastInterferenceReason) {
      this.lastInterferenceReason = reason || 'magnetic_spike';
    }
    this.interferenceRecoveryAnchor = null;
  }

  _applyGyroIntegrationToQuat(quat, omegaCamRadPerSec, dtSec) {
    const rateRad = omegaCamRadPerSec.length();
    if (rateRad <= 1e-4 || dtSec <= 0) return;
    const angle = rateRad * dtSec;
    if (angle > 0.75) return; // guard against anomalous OS timestamp/sensor glitches
    _tmpAxis.copy(omegaCamRadPerSec).divideScalar(rateRad);
    _tmpGyroQ.setFromAxisAngle(_tmpAxis, angle);
    quat.multiply(_tmpGyroQ).normalize();
  }

  _applyGravityHorizonToQuat(quat, gravLocalUnit, gain = 0.035) {
    _tmpGravWorld.copy(gravLocalUnit).applyQuaternion(quat).normalize();
    if (_tmpGravWorld.y < 0) {
      _tmpGravWorld.negate();
    }
    const dotUp = Math.max(-1, Math.min(1, _tmpGravWorld.y));
    const tiltErrRad = Math.acos(dotUp);
    if (tiltErrRad > 0.004 && tiltErrRad < 0.35) {
      _tmpAxis.crossVectors(_tmpGravWorld, UP_AXIS);
      const axisLen = _tmpAxis.length();
      if (axisLen > 1e-4) {
        _tmpAxis.divideScalar(axisLen);
        _tmpQ2.setFromAxisAngle(_tmpAxis, tiltErrRad * gain);
        quat.premultiply(_tmpQ2).normalize();
      }
    }
  }

  setLocation(lat, lng, date = new Date()) {
    const nextDecl = estimateMagneticDeclinationDeg(lat, lng, date);
    if (Number.isFinite(nextDecl)) {
      this.declinationDeg = nextDecl;
    }
    return this.declinationDeg;
  }

  setManualYawNudgeDeg(deg) {
    const n = Number(deg);
    this.manualYawNudgeDeg = Number.isFinite(n)
      ? Math.max(-45, Math.min(45, Math.round(n * 10) / 10))
      : 0;
    return this.manualYawNudgeDeg;
  }

  adjustManualYawNudgeDeg(deltaDeg) {
    return this.setManualYawNudgeDeg(this.manualYawNudgeDeg + (Number(deltaDeg) || 0));
  }

  setYawDriftLock(active) {
    this.yawDriftLockActive = Boolean(active);
    return this.yawDriftLockActive;
  }

  setOrbYawCorrectionRad(rad) {
    if (this.yawDriftLockActive) return;
    if (Number.isFinite(rad)) {
      this.orbYawCorrectionRad = Math.max(-0.7, Math.min(0.7, rad));
    }
  }

  _ingestRelativeQuaternion(curRelQuat, relSourceName, nowMs) {
    const prevRelSource = this.relSource;
    const switchedRelSource = this.relInitialized && prevRelSource !== relSourceName;

    this.relQuat.copy(curRelQuat);
    this.relInitialized = true;
    this.relSource = relSourceName;
    if (relSourceName === 'relative-sensor') {
      this.lastRelSensorTs = nowMs;
    } else if (relSourceName === 'relative-euler') {
      this.lastRelEulerTs = nowMs;
    }
    this.gyroQuat.copy(curRelQuat);
    this.gyroInitialized = true;

    if (!this.initialized) {
      this.quat.copy(curRelQuat);
      this.initialized = true;
      this.source = 'relative-gyro';
      this.headingAccuracyDeg = null;
      this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
      return this.quat;
    }

    if (this.trueNorthLocked && (!this.relYawAligned || switchedRelSource)) {
      const curWorldHeading = extractCameraHeadingDegFromQuat(this.quat);
      const curRelHeading = extractCameraHeadingDegFromQuat(curRelQuat);
      this.relYawToTrueNorthRad = shortestSignedAngleDeg(curRelHeading, curWorldHeading) * DEG2RAD;
      this.relYawAligned = true;
      this.lastRelHeadingAtCompassDeg = curRelHeading;
      this._syncGyroAnchor(this.lastCompassHeadingDeg ?? curWorldHeading, nowMs);
    }

    if (this.relYawAligned) {
      this._composeRelWithTrueNorthYaw(curRelQuat, this.quat);
    } else {
      this.quat.copy(curRelQuat);
    }

    this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
    return this.quat;
  }

  /**
   * Ingests a W3C `RelativeOrientationSensor` quaternion `[qx, qy, qz, qw]` (Android
   * `TYPE_GAME_ROTATION_VECTOR` — 200Hz hardware DSP gyro+accel with zero magnetometer).
   */
  updateFromRelativeSensor(sensorQuatArray, screenOrientDeg = 0, nowMs = Date.now()) {
    const curRelQuat = relativeSensorQuatToThreeCameraQuat(
      sensorQuatArray,
      screenOrientDeg,
      _tmpQ4
    );
    return this._ingestRelativeQuaternion(curRelQuat, 'relative-sensor', nowMs);
  }

  _ingestAbsoluteTargetQuat(targetQ, sourceName, nominalAccDeg, nowMs) {
    const targetHeading = extractCameraHeadingDegFromQuat(targetQ);
    const hasHardwareRel = this._hasActiveRelativeOrientation(nowMs);

    if (!this.initialized || (this.source === 'relative-gyro' && !this.yawDriftLockActive)) {
      if (hasHardwareRel) {
        const curRelHeading = extractCameraHeadingDegFromQuat(this.relQuat);
        this.relYawToTrueNorthRad = shortestSignedAngleDeg(curRelHeading, targetHeading) * DEG2RAD;
        this.relYawAligned = true;
        this.lastRelHeadingAtCompassDeg = curRelHeading;
        this._composeRelWithTrueNorthYaw(this.relQuat, this.quat);
      } else {
        this.quat.copy(targetQ);
      }
      this.initialized = true;
      this.source = sourceName;
      this.trueNorthLocked = true;
      this.headingAccuracyDeg = nominalAccDeg;
      this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
      this.lastCompassHeadingDeg = targetHeading;
      this.lastCompassTs = nowMs;
      this._syncGyroAnchor(targetHeading, nowMs);
      return this.quat;
    }

    if (this.source === 'relative-gyro' && this.yawDriftLockActive) {
      return this.quat;
    }

    // 1) Primary Android path: 60Hz hardware RelativeOrientationSensor / relative-euler drives
    //    all 3 rotation axes at 1:1 precision while absolute compass only trims Earth-Y yaw.
    if (hasHardwareRel) {
      const curRelHeading = extractCameraHeadingDegFromQuat(this.relQuat);
      if (!this.relYawAligned) {
        this.relYawToTrueNorthRad = shortestSignedAngleDeg(curRelHeading, targetHeading) * DEG2RAD;
        this.relYawAligned = true;
        this.lastRelHeadingAtCompassDeg = curRelHeading;
        this._composeRelWithTrueNorthYaw(this.relQuat, this.quat);
        this._syncGyroAnchor(targetHeading, nowMs);
      } else {
        this._composeRelWithTrueNorthYaw(this.relQuat, this.quat);
        const curHeading = extractCameraHeadingDegFromQuat(this.quat);
        const yawErrDeg = shortestSignedAngleDeg(targetHeading, curHeading);
        const dtSec = Math.max(0.01, (nowMs - (this.lastCompassTs || nowMs - 16)) / 1000);
        const compassJumpDeg =
          this.lastCompassHeadingDeg !== null
            ? Math.abs(shortestSignedAngleDeg(targetHeading, this.lastCompassHeadingDeg))
            : 0;
        const relYawStepDeg =
          this.lastRelHeadingAtCompassDeg !== null
            ? Math.abs(shortestSignedAngleDeg(curRelHeading, this.lastRelHeadingAtCompassDeg))
            : 0;
        const isMagneticSpike =
          compassJumpDeg > 20 && relYawStepDeg < 6 && Math.abs(yawErrDeg) > 18;
        const isFastTickFlip = dtSec < 0.14 && Math.abs(yawErrDeg) > 38 && relYawStepDeg < 15;
        const { isGradualDrift, recoveryReady } = this._evaluateCompassGyroAgreement(
          targetHeading,
          nowMs
        );

        if (isMagneticSpike || isFastTickFlip || isGradualDrift) {
          this._enterMagneticInterference(
            nowMs,
            isGradualDrift && !isMagneticSpike && !isFastTickFlip
              ? 'gradual_magnetic_drift'
              : 'magnetic_spike'
          );
        } else if (this.magneticInterference) {
          if (nowMs > this.interferenceUntilMs && recoveryReady) {
            this.magneticInterference = false;
            this.lastInterferenceReason = '';
            this.cleanHeadingBeforeInterferenceDeg = null;
            this._syncGyroAnchor(targetHeading, nowMs);
          } else if (nowMs > this.interferenceUntilMs) {
            this.interferenceUntilMs = nowMs + 2500;
          }
        } else if (!this.yawDriftLockActive) {
          // Hardware RelativeOrientationSensor already tracks 1:1 on 200Hz DSP gyro+accel;
          // use a gentle ~4s complementary yaw trim and attenuate further while panning fast
          // so magnetometer phase lag never pulls stationary models along with camera turns.
          const baseYawGain = Math.min(0.015, Math.max(0.003, dtSec * 0.25));
          const yawGain = relYawStepDeg > 0.8 ? baseYawGain * 0.2 : baseYawGain;
          this.relYawToTrueNorthRad = wrapRadPi(
            this.relYawToTrueNorthRad - yawErrDeg * yawGain * DEG2RAD
          );
          this._composeRelWithTrueNorthYaw(this.relQuat, this.quat);
        }
        this.lastRelHeadingAtCompassDeg = curRelHeading;
      }

      this.source = sourceName;
      this.trueNorthLocked = true;
      this.headingAccuracyDeg = this.magneticInterference ? 28 : nominalAccDeg;
      this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
      this.lastCompassHeadingDeg = targetHeading;
      this.lastCompassTs = nowMs;
      return this.quat;
    }

    // 2) Secondary fallback when hardware RelativeOrientationSensor is unavailable:
    //    self-validate devicemotion gyro so dead or scrambled axes can NEVER freeze tracking.
    this._validateDevicemotionGyroAgainstTarget(targetQ, targetHeading, nowMs);

    const curHeading = extractCameraHeadingDegFromQuat(this.quat);
    const yawErrDeg = shortestSignedAngleDeg(targetHeading, curHeading);
    const yawJump = Math.abs(yawErrDeg);
    const dtSec = Math.max(0.01, (nowMs - (this.lastCompassTs || nowMs - 16)) / 1000);
    const maxExpectedGyroYaw = Math.max(12, this.lastGyroRateDegPerSec * dtSec * 2.2 + 8);
    const hasRecentMotion =
      !this.devicemotionGyroUntrusted && this.lastMotionTs > 0 && nowMs - this.lastMotionTs < 400;
    const isStillSpike =
      sourceName === 'absolute-euler' &&
      hasRecentMotion &&
      yawJump > 24 &&
      this.lastGyroRateDegPerSec < 12;
    const isMagneticSpike = hasRecentMotion && yawJump > 22 && yawJump > maxExpectedGyroYaw;
    const isFastTickFlip = dtSec < 0.14 && yawJump > 38;
    const hasActiveGyro = this._hasActiveGyroStream(nowMs);
    const { isGradualDrift, recoveryReady } = hasActiveGyro
      ? this._evaluateCompassGyroAgreement(targetHeading, nowMs)
      : { isGradualDrift: false, recoveryReady: true };

    if (isStillSpike || isMagneticSpike || isFastTickFlip || isGradualDrift) {
      this._enterMagneticInterference(
        nowMs,
        isGradualDrift && !isStillSpike && !isMagneticSpike && !isFastTickFlip
          ? 'gradual_magnetic_drift'
          : 'magnetic_spike'
      );
      if (hasActiveGyro) {
        // Keep exact hardware pitch & roll from targetQ while holding clean yaw steady
        this._preserveTargetPitchRollWithYaw(targetQ, targetHeading, curHeading, this.quat);
      }
      this.source = sourceName;
      this.trueNorthLocked = true;
      this.headingAccuracyDeg = 28;
      this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
      this.lastCompassHeadingDeg = targetHeading;
      this.lastCompassTs = nowMs;
      return this.quat;
    }

    if (hasActiveGyro) {
      if (this.magneticInterference) {
        if (nowMs > this.interferenceUntilMs && recoveryReady) {
          this.magneticInterference = false;
          this.lastInterferenceReason = '';
          this.cleanHeadingBeforeInterferenceDeg = null;
          this._syncGyroAnchor(targetHeading, nowMs);
        } else {
          if (nowMs > this.interferenceUntilMs) {
            this.interferenceUntilMs = nowMs + 2500;
          }
          this._preserveTargetPitchRollWithYaw(targetQ, targetHeading, curHeading, this.quat);
          this.source = sourceName;
          this.trueNorthLocked = true;
          this.headingAccuracyDeg = 28;
          this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
          this.lastCompassHeadingDeg = targetHeading;
          this.lastCompassTs = nowMs;
          return this.quat;
        }
      }

      const nextDesiredHeading = this.yawDriftLockActive
        ? curHeading
        : normalizeDeg360(
            curHeading + yawErrDeg * Math.min(0.06, Math.max(0.012, dtSec * 1.4))
          );
      this._preserveTargetPitchRollWithYaw(targetQ, targetHeading, nextDesiredHeading, this.quat);
    } else {
      if (nowMs > this.interferenceUntilMs) {
        this.magneticInterference = false;
        this.lastInterferenceReason = '';
        this.cleanHeadingBeforeInterferenceDeg = null;
      }
      if (sourceName === 'absolute-sensor') {
        this.quat.copy(targetQ);
      } else {
        this.quat.slerp(targetQ, 0.85);
      }
    }

    this.source = sourceName;
    this.trueNorthLocked = true;
    this.headingAccuracyDeg = this.magneticInterference ? 28 : nominalAccDeg;
    this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
    this.lastCompassHeadingDeg = targetHeading;
    this.lastCompassTs = nowMs;
    return this.quat;
  }

  /**
   * Ingests a W3C `AbsoluteOrientationSensor` quaternion `[qx, qy, qz, qw]`.
   */
  updateFromAbsoluteSensor(sensorQuatArray, screenOrientDeg = 0, nowMs = Date.now()) {
    const targetQ = absoluteSensorQuatToThreeCameraQuat(
      sensorQuatArray,
      screenOrientDeg,
      this.declinationDeg,
      _tmpQ4
    );
    this.lastAbsSensorTs = nowMs;
    return this._ingestAbsoluteTargetQuat(targetQ, 'absolute-sensor', 6, nowMs);
  }

  /**
   * Ingests `deviceorientation` or `deviceorientationabsolute` events (iOS & Android).
   */
  updateFromDeviceOrientation(event, screenOrientDeg = 0, nowMs = Date.now()) {
    if (!event) return this.quat;
    if (event.alpha === null && event.beta === null && event.gamma === null) return this.quat;

    const alpha = Number(event.alpha) || 0;
    const beta = Number(event.beta) || 0;
    const gamma = Number(event.gamma) || 0;

    // 1) iOS Safari True-North compass (`webkitCompassHeading` clockwise from True North)
    const hasIosCompass =
      typeof event.webkitCompassHeading === 'number' &&
      Number.isFinite(event.webkitCompassHeading) &&
      event.webkitCompassHeading >= 0;

    if (hasIosCompass) {
      const trueHeadingDeg = normalizeDeg360(event.webkitCompassHeading + (Number(screenOrientDeg) || 0));
      const rawAcc = Number(event.webkitCompassAccuracy);
      const compassAcc = Number.isFinite(rawAcc) ? (rawAcc < 0 ? 90 : rawAcc) : 15;

      // iOS relative (alpha, beta, gamma) is CoreMotion's 60Hz gravity-leveled, magnetometer-free pose
      const curRelQuat = deviceOrientationToQuaternion(alpha, beta, gamma, screenOrientDeg);
      const curRelHeading = extractCameraHeadingDegFromQuat(curRelQuat);

      if (!this.initialized || this.source === 'relative-gyro' || !this.relYawAligned) {
        this.relQuat.copy(curRelQuat);
        this.relInitialized = true;
        this.relSource = 'ios-relative';
        this.gyroQuat.copy(curRelQuat);
        this.gyroInitialized = true;
        this.prevRelQuat = curRelQuat.clone();
        this.relYawToTrueNorthRad = shortestSignedAngleDeg(curRelHeading, trueHeadingDeg) * DEG2RAD;
        this.relYawAligned = true;
        this._composeRelWithTrueNorthYaw(curRelQuat, this.quat);
        this.initialized = true;
        this.source = 'ios-compass-fused';
        this.trueNorthLocked = true;
        this.headingAccuracyDeg = Math.round(compassAcc);
        this.lastCompassHeadingDeg = trueHeadingDeg;
        this.lastCompassTs = nowMs;
        this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
        this._syncGyroAnchor(trueHeadingDeg, nowMs);
        return this.quat;
      }

      const prevRelHeading = extractCameraHeadingDegFromQuat(this.relQuat);
      const gyroYawStepDeg = Math.abs(shortestSignedAngleDeg(curRelHeading, prevRelHeading));

      this.relQuat.copy(curRelQuat);
      this.relSource = 'ios-relative';
      this.gyroQuat.copy(curRelQuat);
      this.gyroInitialized = true;
      this.prevRelQuat = curRelQuat.clone();

      // Compose exact CoreMotion orientation with current Earth-Y True-North offset
      this._composeRelWithTrueNorthYaw(curRelQuat, this.quat);

      // Complementary True-North yaw pull with sudden-spike + gradual-drift anomaly rejection
      const predictedHeading = extractCameraHeadingDegFromQuat(this.quat);
      const yawErrDeg = shortestSignedAngleDeg(trueHeadingDeg, predictedHeading);
      const compassJumpDeg =
        this.lastCompassHeadingDeg !== null
          ? Math.abs(shortestSignedAngleDeg(trueHeadingDeg, this.lastCompassHeadingDeg))
          : 0;
      const isMagneticSpike =
        compassJumpDeg > 20 && gyroYawStepDeg < 4.5 && Math.abs(yawErrDeg) > 18;
      const { isGradualDrift, recoveryReady } = this._evaluateCompassGyroAgreement(
        trueHeadingDeg,
        nowMs
      );

      let yawGain = 0.14;
      if (isMagneticSpike || isGradualDrift) {
        this._enterMagneticInterference(
          nowMs,
          isGradualDrift && !isMagneticSpike ? 'gradual_magnetic_drift' : 'magnetic_spike'
        );
        yawGain = 0;
      } else if (this.magneticInterference) {
        if (nowMs > this.interferenceUntilMs && recoveryReady) {
          this.magneticInterference = false;
          this.lastInterferenceReason = '';
          this.cleanHeadingBeforeInterferenceDeg = null;
          this._syncGyroAnchor(trueHeadingDeg, nowMs);
          yawGain = compassAcc > 30 ? 0.025 : compassAcc > 18 ? 0.06 : 0.12;
        } else {
          if (nowMs > this.interferenceUntilMs) {
            this.interferenceUntilMs = nowMs + 2500;
          }
          yawGain = 0;
        }
      } else {
        if (compassAcc > 30) yawGain = 0.008;
        else if (compassAcc > 18) yawGain = 0.02;
        else yawGain = 0.04;
        if (gyroYawStepDeg > 0.8) {
          yawGain *= 0.2;
        }
      }

      if (this.yawDriftLockActive) {
        yawGain = 0;
      }

      if (yawGain > 0) {
        this.relYawToTrueNorthRad = wrapRadPi(
          this.relYawToTrueNorthRad - yawErrDeg * yawGain * DEG2RAD
        );
        this._composeRelWithTrueNorthYaw(curRelQuat, this.quat);
      }

      this.source = 'ios-compass-fused';
      this.trueNorthLocked = true;
      this.headingAccuracyDeg = Math.round(
        this.magneticInterference ? Math.max(30, compassAcc) : compassAcc
      );
      this.lastCompassHeadingDeg = trueHeadingDeg;
      this.lastCompassTs = nowMs;
      this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
      return this.quat;
    }

    // 2) Android/Firefox Earth-referenced `deviceorientationabsolute` (Magnetic North + WMM declination)
    if (event.absolute === true) {
      // Prefer native 60Hz AbsoluteOrientationSensor quaternion when actively streaming
      if (this.source === 'absolute-sensor' && nowMs - this.lastAbsSensorTs < 650) {
        return this.quat;
      }
      // W3C alpha is CCW from Magnetic North; subtracting positive East declination yields CCW from True North
      const trueAlphaDeg = normalizeDeg360(alpha - this.declinationDeg);
      const absQuat = deviceOrientationToQuaternion(trueAlphaDeg, beta, gamma, screenOrientDeg);
      return this._ingestAbsoluteTargetQuat(absQuat, 'absolute-euler', 10, nowMs);
    }

    // 3) Magnetometer-free relative `deviceorientation` (Android Chromium `GAME_ROTATION_VECTOR`
    //    or relative gyro fallback): prefer `RelativeOrientationSensor` quaternion when streaming.
    if (this.relSource === 'relative-sensor' && nowMs - this.lastRelSensorTs < 650) {
      return this.quat;
    }
    const relQuat = deviceOrientationToQuaternion(alpha, beta, gamma, screenOrientDeg);
    return this._ingestRelativeQuaternion(relQuat, 'relative-euler', nowMs);
  }

  /**
   * Ingests `devicemotion` (`rotationRate` + `accelerationIncludingGravity`) to track
   * angular speed for magnetic spike rejection and provide fallback gyro/gravity stabilization
   * ONLY when no hardware `RelativeOrientationSensor` / relative orientation stream is active.
   */
  updateFromDeviceMotion(event, screenOrientDeg = 0, nowMs = Date.now()) {
    if (!event) return;
    const dtSec = this.lastMotionTs > 0 ? Math.min(0.1, Math.max(0.004, (nowMs - this.lastMotionTs) / 1000)) : 0;
    this.lastMotionTs = nowMs;

    const hasHardwareRel = this._hasActiveRelativeOrientation(nowMs);
    const rr = event.rotationRate;
    if (rr && Number.isFinite(rr.alpha) && Number.isFinite(rr.beta) && Number.isFinite(rr.gamma)) {
      const rateDeg = Math.hypot(rr.alpha, rr.beta, rr.gamma);
      this.lastGyroRateDegPerSec = rateDeg;
      if (rateDeg > this.maxGyroRateSeenDegPerSec) {
        this.maxGyroRateSeenDegPerSec = rateDeg;
      }
      this.gyroMotionSampleCount += 1;

      // Only integrate JS devicemotion gyro when NO hardware relative orientation quaternion is active
      if (
        !hasHardwareRel &&
        !this.devicemotionGyroUntrusted &&
        this.initialized &&
        dtSec > 0 &&
        this.source !== 'ios-compass-fused'
      ) {
        if (!this.gyroInitialized) {
          this.gyroQuat.copy(this.quat);
          this.gyroInitialized = true;
        }
        extractDeviceMotionGyroRadPerSec(rr, {
          chromiumAxisOrder: this.chromiumRotationRateOrder,
          screenOrientDeg,
          outVec: _tmpGyroVec
        });
        this._applyGyroIntegrationToQuat(this.gyroQuat, _tmpGyroVec, dtSec);
        if (this.source === 'absolute-sensor' || this.source === 'absolute-euler') {
          this._applyGyroIntegrationToQuat(this.quat, _tmpGyroVec, dtSec);
          this.lastHeadingDeg = extractCameraHeadingDegFromQuat(this.quat);
        }
      }
    }

    // Gravity-vector horizon stabilization ONLY when hardware relative orientation is absent
    // (RelativeOrientationSensor & iOS CoreMotion already fuse gravity at 200Hz in hardware DSP)
    const ag = event.accelerationIncludingGravity;
    if (
      !hasHardwareRel &&
      this.source !== 'ios-compass-fused' &&
      this.initialized &&
      dtSec > 0 &&
      ag &&
      Number.isFinite(ag.x) &&
      Number.isFinite(ag.y) &&
      Number.isFinite(ag.z)
    ) {
      const mag = Math.hypot(ag.x, ag.y, ag.z);
      if (mag >= 8.7 && mag <= 10.9) {
        _tmpGravLocal.set(ag.x / mag, ag.y / mag, ag.z / mag);
        if (screenOrientDeg) {
          _tmpQ3.setFromAxisAngle(Z_AXIS, (Number(screenOrientDeg) || 0) * DEG2RAD);
          _tmpGravLocal.applyQuaternion(_tmpQ3);
        }
        this._applyGravityHorizonToQuat(this.quat, _tmpGravLocal, 0.035);
        if (this.gyroInitialized) {
          this._applyGravityHorizonToQuat(this.gyroQuat, _tmpGravLocal, 0.035);
        }
      }
    }
  }

  /**
   * Returns true when camera orientation is backed by low-latency 60Hz hardware sensor
   * fusion so the render loop can copy `fusedQuat` directly with zero artificial slerp lag.
   */
  shouldUseDirectCameraQuaternion(nowMs = Date.now()) {
    if (!this.initialized) return false;
    return (
      this._hasActiveRelativeOrientation(nowMs) ||
      this.source === 'absolute-sensor' ||
      this.source === 'ios-compass-fused'
    );
  }

  /**
   * Cross-checks persistent magnetometer bias against GPS course-over-ground while
   * the user is walking steadily outdoors (`speed >= 0.9 m/s`, good GPS fix).
   */
  updateFromGpsCourse({ headingDeg, speedMps, accuracyM } = {}) {
    if (this.yawDriftLockActive || !this.initialized || !this.trueNorthLocked) return;
    const h = Number(headingDeg);
    const spd = Number(speedMps);
    const acc = Number(accuracyM);
    if (!Number.isFinite(h) || !Number.isFinite(spd) || spd < 0.9) return;
    if (Number.isFinite(acc) && acc > 18) return;
    if (this.lastGyroRateDegPerSec > 18) return;

    const currentHeading = this.getTrueHeadingDeg();
    const diff = shortestSignedAngleDeg(h, currentHeading);
    // Only adjust if phone appears aimed roughly in the direction of walking (<= 35° off)
    if (Math.abs(diff) <= 35) {
      this.courseBiasDeg = Math.max(
        -25,
        Math.min(25, this.courseBiasDeg + diff * 0.05)
      );
    }
  }

  /**
   * Writes the final True-North world camera Quaternion (including ORB visual lock,
   * learned course bias, and user manual compass nudge) into `outQuat`.
   */
  getCameraQuaternion(outQuat = new THREE.Quaternion()) {
    const totalExtraYawRad =
      -(this.courseBiasDeg + this.manualYawNudgeDeg) * DEG2RAD + this.orbYawCorrectionRad;
    if (Math.abs(totalExtraYawRad) < 1e-5) {
      return outQuat.copy(this.quat);
    }
    _tmpQ2.setFromAxisAngle(UP_AXIS, totalExtraYawRad);
    return outQuat.copy(_tmpQ2).multiply(this.quat).normalize();
  }

  /**
   * Writes a pure magnetometer-free gyro quaternion (for VIO rotational-flow subtraction
   * so compass twitches never corrupt monocular optical-flow translation).
   */
  getPureGyroQuaternion(outQuat = new THREE.Quaternion()) {
    if (this.relInitialized) {
      return outQuat.copy(this.relQuat);
    }
    if (this.gyroInitialized && !this.devicemotionGyroUntrusted) {
      return outQuat.copy(this.gyroQuat);
    }
    return this.getCameraQuaternion(outQuat);
  }

  /**
   * Returns a heading resilient to magnetic interference:
   * - While streaming hardware relative orientation (`RelativeOrientationSensor`, Android
   *   `relative-euler`, iOS CoreMotion) or verified gyro, `this.quat` freezes compass yaw
   *   pull during interference and tracks cleanly at 1:1 on magnetometer-free gyro+accel.
   * - If `requireGyro` is true during magnetic interference and no live gyro is streaming, returns `null`
   *   so IMU footstep dead-reckoning pauses rather than walking along a stale or corrupted compass.
   */
  getInterferenceResilientHeadingDeg(optionsOrNowMs = Date.now()) {
    const opts =
      typeof optionsOrNowMs === 'object' && optionsOrNowMs !== null
        ? optionsOrNowMs
        : { nowMs: optionsOrNowMs };
    const nowMs = Number.isFinite(Number(opts.nowMs)) ? Number(opts.nowMs) : Date.now();
    const requireGyro = Boolean(opts.requireGyro);
    const hasGyro = this._hasActiveGyroStream(nowMs) || this.source === 'ios-compass-fused';
    if (this.magneticInterference && !hasGyro) {
      if (requireGyro) return null;
      if (this.cleanHeadingBeforeInterferenceDeg !== null) {
        return this.cleanHeadingBeforeInterferenceDeg;
      }
    }
    return this.getTrueHeadingDeg();
  }

  getTrueHeadingDeg() {
    const q = this.getCameraQuaternion(_tmpQ1);
    return Number(extractCameraHeadingDegFromQuat(q).toFixed(1));
  }

  getCameraPitchRollDeg() {
    if (!this.initialized) return { pitchDeg: 0, rollDeg: 0 };
    const q = this.getCameraQuaternion(_tmpQ1);
    const { pitchDeg, rollDeg } = extractPitchRollDegFromQuat(q);
    return {
      pitchDeg: Number(pitchDeg.toFixed(1)),
      rollDeg: Number(rollDeg.toFixed(1))
    };
  }

  getSensorQuality({ gpsAccuracyM = null, webxrActive = false } = {}) {
    const acc = this.headingAccuracyDeg;
    const needsCompassCalibration = Boolean(
      !webxrActive &&
        (this.magneticInterference ||
          (this.trueNorthLocked && acc !== null && acc > 25) ||
          this.source === 'relative-gyro')
    );

    let confidenceLabel = 'Relative';
    if (webxrActive) {
      confidenceLabel = '6-DoF XR';
    } else if (this.trueNorthLocked) {
      if (needsCompassCalibration) confidenceLabel = 'Calibrate';
      else if (acc !== null && acc <= 12) confidenceLabel = 'High';
      else confidenceLabel = 'Medium';
    }

    return {
      source: webxrActive ? 'webxr' : this.source,
      relSource: webxrActive ? 'webxr' : this.relSource,
      relativeSensorActive: webxrActive || this._hasActiveRelativeOrientation(),
      trueNorthLocked: webxrActive || this.trueNorthLocked,
      headingDeg: this.initialized ? this.getTrueHeadingDeg() : null,
      headingAccuracyDeg: webxrActive ? 1 : acc,
      gpsAccuracyM: Number.isFinite(Number(gpsAccuracyM)) ? Math.round(Number(gpsAccuracyM)) : null,
      magneticInterference: this.magneticInterference,
      interferenceReason: this.magneticInterference ? this.lastInterferenceReason || 'magnetic' : '',
      needsCompassCalibration,
      declinationDeg: this.declinationDeg,
      manualYawNudgeDeg: this.manualYawNudgeDeg,
      orbYawDeg: Math.round(this.orbYawCorrectionRad * RAD2DEG * 10) / 10,
      confidenceLabel
    };
  }
}

/**
 * 2D ENU Position–Velocity Kalman Filter + IMU Step/Motion Dead-Reckoning.
 * Smooths noisy multipath GPS jumps and glides user position continuously at 60Hz
 * between 1Hz GPS updates so AR lands & sculptures stay rock-steady while walking.
 */
export class ArPositionKalmanFilter {
  constructor() {
    this.initialized = false;
    this.originLat = 0;
    this.originLng = 0;
    this.cosLat = 1;

    // Local ENU meters relative to (originLat, originLng): x = East, z = North
    this.east = 0;
    this.north = 0;
    this.vEast = 0;
    this.vNorth = 0;

    // Decoupled 2x2 covariance (position variance pPP, pos-vel pPV, vel variance pVV)
    this.pPP = 25;
    this.pPV = 0;
    this.pVV = 2;

    this.lastGpsEast = 0;
    this.lastGpsNorth = 0;
    this.lastGpsTs = 0;
    this.lastPredictTs = 0;
    this.sampleCount = 0;
    this.bestAccuracyM = 15;
    this.lastRawAccuracyM = 15;
    this.lastInnovationMeters = 0;
    this.lastAltitude = null;
    this.lastAltitudeAccuracy = null;
    this.lastHeading = null;
    this.lastSpeed = 0;

    // Pending jump / backward-recoil confirmation (prevents multipath spikes from pushing lands away)
    this.pendingJump = null;
    this.pendingBackwardRecoil = null;
    this.gpsInterferenceActive = false;
    this.gpsInterferenceUntilMs = 0;
    this.lastGpsInterferenceReason = '';
    this.recoilRejectedCount = 0;

    // Derived walking course-over-ground when browser coords.heading is null (~90% of mobile sessions)
    this.lastCourseFix = null;
    this.lastDerivedCourse = null;

    // IMU step detector state
    this.lastStepTs = 0;
    this.lastStepHeadingDeg = null;
    this.gravityMagEma = 9.81;
  }

  _latLngToEnu(lat, lng) {
    return {
      east: (lng - this.originLng) * METERS_PER_DEG_LAT * this.cosLat,
      north: (lat - this.originLat) * METERS_PER_DEG_LAT
    };
  }

  _enuToLatLng(east, north) {
    return {
      lat: this.originLat + north / METERS_PER_DEG_LAT,
      lng: this.originLng + east / (METERS_PER_DEG_LAT * this.cosLat)
    };
  }

  /**
   * Advances state forward in time (`dt` seconds) with smooth velocity damping.
   */
  predict(nowMs = Date.now()) {
    if (!this.initialized) return;
    if (!this.lastPredictTs) {
      this.lastPredictTs = nowMs;
      return;
    }
    const dt = Math.max(0, Math.min(2.5, (nowMs - this.lastPredictTs) / 1000));
    this.lastPredictTs = nowMs;
    if (dt <= 1e-4) return;

    this.east += this.vEast * dt;
    this.north += this.vNorth * dt;

    // Gentle exponential damping so velocity returns cleanly to 0 when user stops walking
    const damp = Math.exp(-dt / 1.15);
    this.vEast *= damp;
    this.vNorth *= damp;
    if (Math.hypot(this.vEast, this.vNorth) < 0.04) {
      this.vEast = 0;
      this.vNorth = 0;
    }

    // Clamp dead-reckoning drift to at most 3.5m from the last trusted GPS measurement
    const driftE = this.east - this.lastGpsEast;
    const driftN = this.north - this.lastGpsNorth;
    const drift = Math.hypot(driftE, driftN);
    if (drift > 3.5) {
      const s = 3.5 / drift;
      this.east = this.lastGpsEast + driftE * s;
      this.north = this.lastGpsNorth + driftN * s;
      this.vEast *= 0.4;
      this.vNorth *= 0.4;
    }

    // Covariance prediction (process noise qAcc ~ 0.85 m/s^2)
    const q = 0.85;
    const dt2 = dt * dt;
    const dt3 = dt2 * dt;
    const dt4 = dt2 * dt2;
    this.pPP = this.pPP + 2 * this.pPV * dt + this.pVV * dt2 + 0.25 * dt4 * q;
    this.pPV = this.pPV + this.pVV * dt + 0.5 * dt3 * q;
    this.pVV = Math.min(9, this.pVV + dt2 * q);
  }

  /**
   * Ingests a Geolocation position fix with multipath spike gating + Kalman update.
   */
  updateGps(pos, nowMs = Date.now()) {
    const coords = pos?.coords || pos;
    if (!coords) return null;
    const lat = Number(coords.latitude ?? coords.lat);
    const lng = Number(coords.longitude ?? coords.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;

    const rawAcc = Number(coords.accuracy);
    const accuracy = Number.isFinite(rawAcc) && rawAcc > 0 ? rawAcc : 15;
    const speed =
      coords.speed !== null && coords.speed !== undefined && Number.isFinite(Number(coords.speed)) && Number(coords.speed) >= 0
        ? Number(coords.speed)
        : null;
    const heading =
      coords.heading !== null && coords.heading !== undefined && Number.isFinite(Number(coords.heading))
        ? Number(coords.heading)
        : null;
    const altitude =
      coords.altitude !== null && coords.altitude !== undefined && Number.isFinite(Number(coords.altitude))
        ? Number(coords.altitude)
        : null;
    const rawAltAcc =
      coords.altitudeAccuracy !== null &&
      coords.altitudeAccuracy !== undefined &&
      Number.isFinite(Number(coords.altitudeAccuracy)) &&
      Number(coords.altitudeAccuracy) >= 0
        ? Number(coords.altitudeAccuracy)
        : null;

    if (!this.initialized) {
      this.initialized = true;
      this.originLat = lat;
      this.originLng = lng;
      this.cosLat = Math.max(0.08, Math.cos(lat * DEG2RAD));
      this.east = 0;
      this.north = 0;
      this.vEast = 0;
      this.vNorth = 0;
      this.pPP = Math.max(4, Math.min(100, accuracy * accuracy * 0.45));
      this.pPV = 0;
      this.pVV = 1.5;
      this.lastGpsEast = 0;
      this.lastGpsNorth = 0;
      this.lastGpsTs = nowMs;
      this.lastPredictTs = nowMs;
      this.sampleCount = 1;
      this.bestAccuracyM = accuracy;
      this.lastRawAccuracyM = accuracy;
      this.lastInnovationMeters = 0;
      this.lastCourseFix = accuracy <= 18 ? { east: 0, north: 0, ts: nowMs, accuracy } : null;
      this.lastAltitude = altitude;
      this.lastAltitudeAccuracy = rawAltAcc;
      this.lastHeading = heading;
      this.lastSpeed = speed ?? 0;
      return this.getFilteredLocation();
    }

    this.predict(nowMs);
    this.lastRawAccuracyM = accuracy;
    const meas = this._latLngToEnu(lat, lng);
    const innovE = meas.east - this.east;
    const innovN = meas.north - this.north;
    const innovDist = Math.hypot(innovE, innovN);
    this.lastInnovationMeters = Number(innovDist.toFixed(2));
    const dtGpsSec = Math.max(0.25, (nowMs - this.lastGpsTs) / 1000);
    const impliedSpeed = innovDist / dtGpsSec;

    // Multipath spike rejection: reject huge low-accuracy glitches when already tightly locked
    const currentSigma = Math.sqrt(Math.max(1, this.pPP));
    if (this.sampleCount >= 2 && accuracy > 35 && currentSigma < 10 && innovDist > 12) {
      this.gpsInterferenceActive = true;
      this.gpsInterferenceUntilMs = Math.max(this.gpsInterferenceUntilMs, nowMs + 6000);
      this.lastGpsInterferenceReason = 'gps_multipath_spike';
      return this.getFilteredLocation();
    }

    // Impossible single-fix teleport gating (require 2 consecutive nearby fixes to confirm large jump)
    let relocated = false;
    if (this.sampleCount >= 2 && innovDist > 20 && impliedSpeed > 14 && dtGpsSec < 8) {
      if (
        this.pendingJump &&
        nowMs - this.pendingJump.t < 6000 &&
        Math.hypot(meas.east - this.pendingJump.east, meas.north - this.pendingJump.north) <= 15
      ) {
        // Confirmed real relocation — reset filter cleanly to new spot without double-applying innovation
        this.east = meas.east;
        this.north = meas.north;
        this.vEast = 0;
        this.vNorth = 0;
        this.pPP = Math.max(4, accuracy * accuracy * 0.45);
        this.pPV = 0;
        this.pVV = 1.5;
        this.pendingJump = null;
        this.pendingBackwardRecoil = null;
        this.lastCourseFix = accuracy <= 18 ? { east: meas.east, north: meas.north, ts: nowMs, accuracy } : null;
        relocated = true;
      } else {
        this.pendingJump = { east: meas.east, north: meas.north, t: nowMs };
        this.gpsInterferenceActive = true;
        this.gpsInterferenceUntilMs = Math.max(this.gpsInterferenceUntilMs, nowMs + 6000);
        this.lastGpsInterferenceReason = 'gps_teleport_spike';
        return this.getFilteredLocation();
      }
    } else {
      this.pendingJump = null;
    }

    // Directional backward-recoil gate: while walking toward a land, reject single-fix degraded
    // multipath pulls opposite to the walking vector so lands don't rush away from the viewport.
    let confirmedBackwardReset = false;
    if (this.sampleCount >= 2 && !relocated) {
      const velMag = Math.hypot(this.vEast, this.vNorth);
      let walkDirE = 0;
      let walkDirN = 0;
      let hasWalkDir = false;
      if (velMag >= 0.35) {
        walkDirE = this.vEast / velMag;
        walkDirN = this.vNorth / velMag;
        hasWalkDir = true;
      } else if (this.lastStepHeadingDeg !== null && nowMs - this.lastStepTs < 4500) {
        const rad = this.lastStepHeadingDeg * DEG2RAD;
        walkDirE = Math.sin(rad);
        walkDirN = Math.cos(rad);
        hasWalkDir = true;
      } else if (
        this.lastDerivedCourse &&
        nowMs - this.lastDerivedCourse.ts < 8000 &&
        this.lastDerivedCourse.speedMps >= 0.6
      ) {
        const rad = this.lastDerivedCourse.headingDeg * DEG2RAD;
        walkDirE = Math.sin(rad);
        walkDirN = Math.cos(rad);
        hasWalkDir = true;
      }

      if (hasWalkDir) {
        const alongWalk = innovE * walkDirE + innovN * walkDirN;
        const isDegradedBackwardFix =
          accuracy > Math.max(12, this.bestAccuracyM * 1.4) ||
          (dtGpsSec >= 2.2 && accuracy > 10) ||
          alongWalk < -7.5;
        if (alongWalk < -4.5 && isDegradedBackwardFix) {
          if (
            this.pendingBackwardRecoil &&
            nowMs - this.pendingBackwardRecoil.t < 6000 &&
            Math.hypot(
              meas.east - this.pendingBackwardRecoil.east,
              meas.north - this.pendingBackwardRecoil.north
            ) <= 12
          ) {
            // Two agreeing fixes confirm genuine direction change/relocation
            this.pendingBackwardRecoil = null;
            confirmedBackwardReset = true;
          } else {
            this.pendingBackwardRecoil = { east: meas.east, north: meas.north, t: nowMs };
            this.recoilRejectedCount += 1;
            this.gpsInterferenceActive = true;
            this.gpsInterferenceUntilMs = Math.max(this.gpsInterferenceUntilMs, nowMs + 6000);
            this.lastGpsInterferenceReason = 'gps_backward_recoil';
            return this.getFilteredLocation();
          }
        } else {
          this.pendingBackwardRecoil = null;
        }
      } else {
        this.pendingBackwardRecoil = null;
      }
    }

    if (!relocated) {
      // Kalman measurement update with post-dropout degraded-fix velocity-kick protection
      const isPostDropoutDegraded = dtGpsSec >= 2.5 && accuracy > 14;
      const measSigma = isPostDropoutDegraded
        ? Math.max(4.0, accuracy * 1.1)
        : Math.max(2.0, accuracy * 0.65);
      const R = measSigma * measSigma;
      const S = this.pPP + R;
      const kP = this.pPP / S;
      const rawKV = isPostDropoutDegraded || confirmedBackwardReset ? 0 : this.pPV / S;

      this.east += kP * innovE;
      this.north += kP * innovN;

      // Clamp velocity correction impulse so a single noisy GPS tick never injects runaway drift velocity
      let dvE = rawKV * innovE;
      let dvN = rawKV * innovN;
      const dvMag = Math.hypot(dvE, dvN);
      if (dvMag > 1.5) {
        const s = 1.5 / dvMag;
        dvE *= s;
        dvN *= s;
      }
      if (isPostDropoutDegraded) {
        this.vEast *= 0.45;
        this.vNorth *= 0.45;
        this.gpsInterferenceActive = true;
        this.gpsInterferenceUntilMs = Math.max(this.gpsInterferenceUntilMs, nowMs + 4500);
        this.lastGpsInterferenceReason = 'gps_post_dropout_degraded';
      } else if (confirmedBackwardReset) {
        this.vEast *= 0.35;
        this.vNorth *= 0.35;
      } else {
        this.vEast += dvE;
        this.vNorth += dvN;
      }

      const nextPP = (1 - kP) * this.pPP;
      const nextPV = (1 - kP) * this.pPV * (isPostDropoutDegraded ? 0.35 : 1);
      const nextVV = Math.max(0.05, this.pVV - rawKV * this.pPV);
      this.pPP = nextPP;
      this.pPV = nextPV;
      this.pVV = nextVV;

      if (
        !isPostDropoutDegraded &&
        nowMs > this.gpsInterferenceUntilMs &&
        accuracy <= 20 &&
        innovDist < 8
      ) {
        this.gpsInterferenceActive = false;
        this.lastGpsInterferenceReason = '';
      }
    }

    // Derive walking GPS course-over-ground between clean fixes (covers ~90% of mobile sessions where coords.heading is null)
    if (!relocated && accuracy <= 18) {
      if (!this.lastCourseFix) {
        this.lastCourseFix = { east: meas.east, north: meas.north, ts: nowMs, accuracy };
      } else {
        const courseDtSec = (nowMs - this.lastCourseFix.ts) / 1000;
        const dE = meas.east - this.lastCourseFix.east;
        const dN = meas.north - this.lastCourseFix.north;
        const dDist = Math.hypot(dE, dN);
        if (courseDtSec >= 1.5 && courseDtSec <= 12 && dDist >= 4.0 && dDist <= 28) {
          const derivedSpeed = dDist / courseDtSec;
          if (derivedSpeed >= 0.8 && derivedSpeed <= 4.5) {
            this.lastDerivedCourse = {
              headingDeg: Number(normalizeDeg360(Math.atan2(dE, dN) * RAD2DEG).toFixed(1)),
              speedMps: Number(derivedSpeed.toFixed(2)),
              accuracyM: accuracy,
              ts: nowMs
            };
            this.lastCourseFix = { east: meas.east, north: meas.north, ts: nowMs, accuracy };
          }
        } else if (courseDtSec > 12 || dDist > 28) {
          this.lastCourseFix = { east: meas.east, north: meas.north, ts: nowMs, accuracy };
        }
      }
    }

    // Fuse explicit GPS velocity vector when walking steadily
    if (speed !== null && speed >= 0.6 && speed <= 8 && heading !== null) {
      const hRad = heading * DEG2RAD;
      const gpsVE = speed * Math.sin(hRad);
      const gpsVN = speed * Math.cos(hRad);
      this.vEast = this.vEast * 0.45 + gpsVE * 0.55;
      this.vNorth = this.vNorth * 0.45 + gpsVN * 0.55;
    }

    this.lastGpsEast = meas.east;
    this.lastGpsNorth = meas.north;
    this.lastGpsTs = nowMs;
    this.sampleCount += 1;
    this.bestAccuracyM = Math.min(this.bestAccuracyM, accuracy);
    if (altitude !== null) {
      const prevAltAcc = this.lastAltitudeAccuracy;
      const isDegradedIndoorSpike =
        this.lastAltitude !== null &&
        rawAltAcc !== null &&
        prevAltAcc !== null &&
        ((rawAltAcc > 18 && prevAltAcc <= 6) ||
          (rawAltAcc > prevAltAcc * 2.5 && rawAltAcc > 8));
      if (!isDegradedIndoorSpike) {
        if (this.lastAltitude === null) {
          this.lastAltitude = altitude;
          this.lastAltitudeAccuracy = rawAltAcc;
        } else {
          // Accuracy-weighted EMA: sharper vertical updates when altitudeAccuracy is tight
          let alpha = 0.3;
          if (rawAltAcc !== null && prevAltAcc !== null && rawAltAcc + prevAltAcc > 0) {
            const measWeight = 1 / Math.max(0.5, rawAltAcc * rawAltAcc);
            const prevWeight = 1 / Math.max(0.5, prevAltAcc * prevAltAcc);
            alpha = Math.max(0.12, Math.min(0.65, measWeight / (measWeight + prevWeight)));
          } else if (rawAltAcc !== null && rawAltAcc <= 3) {
            alpha = 0.45;
          } else if (rawAltAcc !== null && rawAltAcc > 12) {
            alpha = 0.14;
          }
          this.lastAltitude = this.lastAltitude * (1 - alpha) + altitude * alpha;
          if (rawAltAcc !== null) {
            this.lastAltitudeAccuracy =
              prevAltAcc === null ? rawAltAcc : Number((prevAltAcc * (1 - alpha) + rawAltAcc * alpha).toFixed(2));
          }
        }
      }
    } else if (rawAltAcc !== null && this.lastAltitudeAccuracy === null) {
      this.lastAltitudeAccuracy = rawAltAcc;
    }
    this.lastHeading = heading;
    this.lastSpeed = speed ?? Math.hypot(this.vEast, this.vNorth);

    return this.getFilteredLocation();
  }

  /**
   * Ingests `devicemotion` acceleration to detect walking steps and advance smooth
   * local ENU dead-reckoning between 1Hz GPS ticks (stays 0 when standing still).
   * Guards against injecting footsteps along magnetically corrupted compass headings.
   */
  updateImuMotion({
    accelWithGravity,
    headingDeg,
    magneticInterference = false,
    headingAccuracyDeg = null,
    fallbackHeadingDeg = null,
    nowMs = Date.now()
  } = {}) {
    if (!this.initialized || !accelWithGravity) return false;
    const ax = Number(accelWithGravity.x);
    const ay = Number(accelWithGravity.y);
    const az = Number(accelWithGravity.z);
    if (!Number.isFinite(ax) || !Number.isFinite(ay) || !Number.isFinite(az)) return false;

    const mag = Math.hypot(ax, ay, az);
    this.gravityMagEma = this.gravityMagEma * 0.94 + mag * 0.06;
    const dynamicPeak = mag - this.gravityMagEma;

    const parsedHeadingAcc =
      headingAccuracyDeg !== null && headingAccuracyDeg !== undefined
        ? Number(headingAccuracyDeg)
        : null;
    const compassUntrusted =
      Boolean(magneticInterference) ||
      (parsedHeadingAcc !== null && Number.isFinite(parsedHeadingAcc) && parsedHeadingAcc > 28);

    let effectiveHeadingDeg = Number(headingDeg);
    if (compassUntrusted) {
      const parsedFallback =
        fallbackHeadingDeg !== null && fallbackHeadingDeg !== undefined
          ? Number(fallbackHeadingDeg)
          : NaN;
      if (!Number.isFinite(parsedFallback)) {
        return false;
      }
      effectiveHeadingDeg = parsedFallback;
    }

    // Real human walking footstep impulse: 1.35..6.5 m/s^2 peak with >= 340ms cadence spacing
    if (
      dynamicPeak >= 1.35 &&
      dynamicPeak <= 6.5 &&
      nowMs - this.lastStepTs >= 340 &&
      Number.isFinite(effectiveHeadingDeg)
    ) {
      this.predict(nowMs);
      this.lastStepTs = nowMs;
      this.lastStepHeadingDeg = normalizeDeg360(effectiveHeadingDeg);
      const hRad = effectiveHeadingDeg * DEG2RAD;
      const stepVel = 1.15; // smooth ~1.15 m/s walking pace (~0.65m step after damping)
      this.vEast = this.vEast * 0.35 + Math.sin(hRad) * stepVel * 0.65;
      this.vNorth = this.vNorth * 0.35 + Math.cos(hRad) * stepVel * 0.65;
      return true;
    }
    return false;
  }

  getTrackingDiagnostics(nowMs = Date.now()) {
    if (this.gpsInterferenceActive && nowMs > this.gpsInterferenceUntilMs) {
      this.gpsInterferenceActive = false;
      this.lastGpsInterferenceReason = '';
    }
    const filteredAccuracyM = Math.round(Math.max(1.5, Math.sqrt(Math.max(1, this.pPP))) * 10) / 10;
    return {
      gpsInterference: this.gpsInterferenceActive,
      reason: this.gpsInterferenceActive ? this.lastGpsInterferenceReason || 'gps_interference' : '',
      rawAccuracyM: Math.round(this.lastRawAccuracyM * 10) / 10,
      filteredAccuracyM,
      recoilRejectedCount: this.recoilRejectedCount,
      lastInnovationMeters: this.lastInnovationMeters,
      derivedCourse: this.lastDerivedCourse
    };
  }

  getFilteredLocation() {
    if (!this.initialized) return null;
    const { lat, lng } = this._enuToLatLng(this.east, this.north);
    const estAcc = Math.round(Math.max(1.5, Math.sqrt(Math.max(1, this.pPP))) * 10) / 10;
    return {
      lat,
      lng,
      accuracy: estAcc,
      rawAccuracy: Math.round(this.lastRawAccuracyM * 10) / 10,
      gpsInterference: this.gpsInterferenceActive,
      recoilRejectedCount: this.recoilRejectedCount,
      derivedCourse: this.lastDerivedCourse,
      altitude: this.lastAltitude,
      altitudeAccuracy: this.lastAltitudeAccuracy,
      heading: this.lastHeading,
      speed: Number(Math.hypot(this.vEast, this.vNorth).toFixed(2))
    };
  }

  /**
   * Computes real-time 60Hz sub-meter ENU displacement relative to a reference React `location`
   * so `nearbyGroup` glides smoothly as the user walks without triggering React re-renders.
   */
  getLiveSubmeterDeltaMeters(referenceLoc, nowMs = Date.now()) {
    if (!this.initialized || !referenceLoc) return { east: 0, north: 0 };
    const refLat = Number(referenceLoc.lat);
    const refLng = Number(referenceLoc.lng);
    if (!Number.isFinite(refLat) || !Number.isFinite(refLng)) return { east: 0, north: 0 };
    this.predict(nowMs);
    const refEnu = this._latLngToEnu(refLat, refLng);
    return {
      east: this.east - refEnu.east,
      north: this.north - refEnu.north
    };
  }
}
