import {
  CALIBRATION_MIN_SECTORS,
  CALIBRATION_PITCH_HALF_DEG,
  CALIBRATION_WEBXR_MIN_SECTORS,
  CALIBRATION_YAW_HALF_DEG,
  computeRelocationThresholdMeters
} from '../utils/arCalibrationManager.js';

const POPCOUNT_4BIT = [0, 1, 1, 2, 1, 2, 2, 3, 1, 2, 2, 3, 2, 3, 3, 4];

/**
 * Computes exact bit-level Hamming distance (0..64) between two 64-bit hex perceptual dHashes.
 */
export function computeHexHammingDistance(hexA, hexB) {
  const a = String(hexA || '').trim().toLowerCase();
  const b = String(hexB || '').trim().toLowerCase();
  if (!a || !b || a.length !== b.length || !/^[0-9a-f]+$/.test(a) || !/^[0-9a-f]+$/.test(b)) {
    return null;
  }
  let bits = 0;
  for (let i = 0; i < a.length; i += 1) {
    const xor = parseInt(a[i], 16) ^ parseInt(b[i], 16);
    bits += POPCOUNT_4BIT[xor & 0xf];
  }
  return bits;
}

function toFiniteNumber(value) {
  if (value === null || value === undefined || value === '') return null;
  const n = Number(value);
  return Number.isFinite(n) ? n : null;
}

export function shortestAngleDeltaDeg(a, b) {
  const numA = toFiniteNumber(a);
  const numB = toFiniteNumber(b);
  if (numA === null || numB === null) return null;
  let d = numA - numB;
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return d;
}

/**
 * Evaluates whether the mobile device physically relocated since `checkpoint` was captured.
 *
 * Hardened against false positives:
 * - Rotating or tilting the phone in place (e.g., looking down while checking Map/Publish)
 *   NEVER invalidates calibration.
 * - Single-frame perceptual hash jitter (auto-exposure, passersby) NEVER invalidates calibration.
 * - Uses accuracy-aware physical GPS thresholds (`max(15m, min(35m, accuracy * 2.0))`) so
 *   indoor/urban multipath jitter never causes spurious calibration drops.
 */
export function evaluateSubstantialDeviceMovement({ checkpoint, current, nowMs = Date.now() } = {}) {
  if (!checkpoint || !current) {
    return {
      movedSubstantially: false,
      reason: '',
      summary: '',
      distanceMeters: null,
      yawDeltaDeg: null,
      pitchDeltaDeg: null,
      visualHammingBits: null,
      awayMs: 0
    };
  }

  const awayMs = Math.max(0, (toFiniteNumber(nowMs) ?? Date.now()) - (toFiniteNumber(checkpoint.capturedAt) ?? Date.now()));

  let distanceMeters = null;
  const lat1 = toFiniteNumber(checkpoint.lat);
  const lng1 = toFiniteNumber(checkpoint.lng);
  const lat2 = toFiniteNumber(current.lat);
  const lng2 = toFiniteNumber(current.lng);
  if (lat1 !== null && lng1 !== null && lat2 !== null && lng2 !== null) {
    const cosLat = Math.max(0.08, Math.cos((((lat1 + lat2) / 2) * Math.PI) / 180));
    distanceMeters = Math.round(
      Math.hypot((lat2 - lat1) * 111320, (lng2 - lng1) * 111320 * cosLat) * 10
    ) / 10;
  }

  const rawYawDelta = shortestAngleDeltaDeg(current.yawDeg, checkpoint.yawDeg);
  const yawDeltaDeg = rawYawDelta === null ? null : Math.round(Math.abs(rawYawDelta) * 10) / 10;
  const curPitch = toFiniteNumber(current.pitchDeg);
  const prevPitch = toFiniteNumber(checkpoint.pitchDeg);
  const pitchDeltaDeg =
    curPitch !== null && prevPitch !== null
      ? Math.round(Math.abs(curPitch - prevPitch) * 10) / 10
      : null;
  const visualHammingBits = computeHexHammingDistance(checkpoint.visualDHash, current.visualDHash);

  const accA = toFiniteNumber(checkpoint.accuracy) ?? 10;
  const accB = toFiniteNumber(current.accuracy) ?? 10;
  const gpsThresholdM = computeRelocationThresholdMeters(accA, accB);

  if (distanceMeters !== null && distanceMeters >= gpsThresholdM) {
    return {
      movedSubstantially: true,
      reason: 'gps_moved',
      summary: `Moved ~${Math.round(distanceMeters)}m — pan slowly to re-lock this spot.`,
      distanceMeters,
      yawDeltaDeg,
      pitchDeltaDeg,
      visualHammingBits,
      awayMs
    };
  }

  // Only flag away_stale after a long absence (>= 2 min) paired with meaningful physical travel (>= 10m)
  if (awayMs >= 120000 && distanceMeters !== null && distanceMeters >= 10) {
    return {
      movedSubstantially: true,
      reason: 'away_stale',
      summary: `Moved ~${Math.round(distanceMeters)}m while away — pan slowly to re-lock.`,
      distanceMeters,
      yawDeltaDeg,
      pitchDeltaDeg,
      visualHammingBits,
      awayMs
    };
  }

  return {
    movedSubstantially: false,
    reason: '',
    summary: '',
    distanceMeters,
    yawDeltaDeg,
    pitchDeltaDeg,
    visualHammingBits,
    awayMs
  };
}

export class ProofOfLocationTracker {
  constructor() {
    this.canvas = document.createElement('canvas');
    this.canvas.width = 48;
    this.canvas.height = 36;
    this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });

    this.gpsSamples = [];
    this.gyroSamples = 0;
    this.cameraFrames = 0;
    this.webxrFrames = 0;
    this.prevFrame = null;
    this.prevGyro = null;
    this.latestGyro = null;
    this.flowMatches = 0;
    this.flowTotal = 0;
    this.horizonLuminance = 128;
    this.meanLuminance = 128;
    this.ambientPalette = ['#00f5d4', '#1b263b', '#ffd166'];
    this.visualDHash = '';
    this.cameraResolution = 'unknown';
    this.cameraFacingMode = 'environment';
    this.startedAt = Date.now();

    // Multi-angle Scene Analysis Coverage grid (4 yaw cols x 3 pitch rows = 12 sectors)
    this.scanCols = 4;
    this.scanRows = 3;
    this.scanTargetCount = CALIBRATION_MIN_SECTORS;
    this.webxrActive = false;
    this.fusedHeading = null;
    this.scanSectors = new Array(this.scanCols * this.scanRows).fill(false);
    // Fine spatial grid for live grayscale-vs-color unmapped viewport preview
    this.fineCols = 16;
    this.fineRows = 12;
    this.fineMapped = new Uint8Array(this.fineCols * this.fineRows);
    this.anchorYawDeg = null;
    this.anchorPitchDeg = null;
    this.anchorYawSource = null;
    this.latestPose = null;
    this.sceneContrast = 0;
    this.latestGray = null;
  }

  setWebxrActive(active) {
    this.webxrActive = Boolean(active);
    this.scanTargetCount = this.webxrActive
      ? CALIBRATION_WEBXR_MIN_SECTORS
      : CALIBRATION_MIN_SECTORS;
    if (this.webxrActive) {
      // ARCore WebXR owns the hardware camera directly (<video> is released), so ensure
      // stale pre-WebXR zero contrast / zero luminance values never block WebXR scan progress.
      if (this.cameraFrames === 0) {
        this.sceneContrast = Math.max(this.sceneContrast, 12);
        this.meanLuminance = Math.max(this.meanLuminance, 128);
        this.horizonLuminance = Math.max(this.horizonLuminance, 128);
      }
    }
  }

  recordFusedHeading({ headingDeg, pitchDeg = null, source = 'fused', trueNorthLocked = false } = {}) {
    const h = toFiniteNumber(headingDeg);
    if (h === null) return;
    this.fusedHeading = {
      headingDeg: h,
      pitchDeg: toFiniteNumber(pitchDeg),
      source,
      trueNorthLocked: Boolean(trueNorthLocked),
      t: Date.now()
    };
  }

  /**
   * Resets spatial scene mapping coverage, fine unmapped grid, heading anchor, and optical-flow
   * buffers cleanly so a fresh scan can run from the device's current position and facing angle.
   */
  resetSceneScan({ preserveGps = true } = {}) {
    if (!preserveGps) {
      this.gpsSamples = [];
    }
    this.cameraFrames = 0;
    this.webxrFrames = 0;
    this.prevFrame = null;
    this.prevGyro = null;
    this.flowMatches = 0;
    this.flowTotal = 0;
    this.visualDHash = '';
    this.startedAt = Date.now();
    this.scanSectors = new Array(this.scanCols * this.scanRows).fill(false);
    this.fineMapped = new Uint8Array(this.fineCols * this.fineRows);
    this.anchorYawDeg = null;
    this.anchorPitchDeg = null;
    this.anchorYawSource = null;
    this.latestPose = null;
    this.sceneContrast = 0;
    this.meanLuminance = 128;
    this.horizonLuminance = 128;
    this.latestGray = null;
    return this.getSceneCoverage();
  }

  /**
   * Completes scene coverage cleanly when stationary Quick-Lock unlocks AR on a
   * detailed, landmark-rich scene with reliable GPS so all 12 logo tiles illuminate
   * and the unmapped overlay clears immediately.
   */
  completeQuickLock() {
    this.scanSectors.fill(true);
    this.fineMapped.fill(1);
    if (this.cameraFrames < 4) {
      this.cameraFrames = 4;
    }
    return this.getSceneCoverage();
  }

  /**
   * Captures a lightweight checkpoint of device location, orientation, and scene visual hash
   * right when the user leaves mapping mode.
   */
  captureScanCheckpoint(location = null) {
    const latestGps = this.gpsSamples.length
      ? this.gpsSamples[this.gpsSamples.length - 1]
      : null;
    const cov = this.getSceneCoverage();
    const fusedYaw = toFiniteNumber(this.fusedHeading?.headingDeg);
    const fusedPitch = toFiniteNumber(this.fusedHeading?.pitchDeg);
    const gyroAlpha = toFiniteNumber(this.latestGyro?.alpha);
    const gyroBeta = toFiniteNumber(this.latestGyro?.beta);
    const poseYaw = toFiniteNumber(this.latestPose?.yawDeg);
    const posePitch = toFiniteNumber(this.latestPose?.pitchDeg);
    const hasFused = fusedYaw !== null;
    const hasGyro = gyroAlpha !== null;
    return {
      lat: toFiniteNumber(location?.lat) ?? toFiniteNumber(latestGps?.lat),
      lng: toFiniteNumber(location?.lng) ?? toFiniteNumber(latestGps?.lng),
      accuracy: toFiniteNumber(location?.accuracy) ?? toFiniteNumber(latestGps?.accuracy),
      yawSource: hasFused ? 'fused' : hasGyro ? 'gyro' : 'pose',
      yawDeg: hasFused ? fusedYaw : hasGyro ? gyroAlpha : poseYaw,
      pitchDeg:
        hasFused && fusedPitch !== null
          ? fusedPitch
          : hasGyro && gyroBeta !== null
            ? gyroBeta - 90
            : posePitch,
      visualDHash: this.visualDHash || '',
      horizonLuminance: this.horizonLuminance,
      scannedCount: cov.scannedCount,
      optimal: cov.optimal,
      capturedAt: Date.now()
    };
  }

  evaluateMovementSince(
    checkpoint,
    { location = null, yawDeg = null, pitchDeg = null, visualDHash = null, nowMs = Date.now() } = {}
  ) {
    const latestGps = this.gpsSamples.length
      ? this.gpsSamples[this.gpsSamples.length - 1]
      : null;
    const fusedYaw = toFiniteNumber(this.fusedHeading?.headingDeg);
    const fusedPitch = toFiniteNumber(this.fusedHeading?.pitchDeg);
    const gyroAlpha = toFiniteNumber(this.latestGyro?.alpha);
    const gyroBeta = toFiniteNumber(this.latestGyro?.beta);
    const poseYaw = toFiniteNumber(this.latestPose?.yawDeg);
    const posePitch = toFiniteNumber(this.latestPose?.pitchDeg);
    const explicitYaw = toFiniteNumber(yawDeg);
    const explicitPitch = toFiniteNumber(pitchDeg);
    const preferFused = checkpoint?.yawSource === 'fused' && fusedYaw !== null;
    const preferGyro = checkpoint?.yawSource === 'gyro' && gyroAlpha !== null;
    const current = {
      lat: toFiniteNumber(location?.lat) ?? toFiniteNumber(latestGps?.lat),
      lng: toFiniteNumber(location?.lng) ?? toFiniteNumber(latestGps?.lng),
      accuracy: toFiniteNumber(location?.accuracy) ?? toFiniteNumber(latestGps?.accuracy),
      yawDeg:
        explicitYaw ??
        (preferFused ? fusedYaw : preferGyro ? gyroAlpha : fusedYaw ?? poseYaw ?? gyroAlpha),
      pitchDeg:
        explicitPitch ??
        (preferFused && fusedPitch !== null
          ? fusedPitch
          : preferGyro && gyroBeta !== null
            ? gyroBeta - 90
            : posePitch ?? (gyroBeta !== null ? gyroBeta - 90 : null)),
      visualDHash: visualDHash !== null ? visualDHash : this.visualDHash || ''
    };
    return evaluateSubstantialDeviceMovement({ checkpoint, current, nowMs });
  }

  _markFinePatch(relYawDeg, relPitchDeg) {
    const halfYaw = CALIBRATION_YAW_HALF_DEG;
    const halfPitch = CALIBRATION_PITCH_HALF_DEG;
    const yawSpan = halfYaw * 2;
    const pitchSpan = halfPitch * 2;
    const patchHalfYaw = Math.max(12, halfYaw * 0.45);
    const patchHalfPitch = Math.max(8, halfPitch * 0.55);
    const minYaw = Math.max(-halfYaw, relYawDeg - patchHalfYaw);
    const maxYaw = Math.min(halfYaw - 0.1, relYawDeg + patchHalfYaw);
    const minPitch = Math.max(-halfPitch, relPitchDeg - patchHalfPitch);
    const maxPitch = Math.min(halfPitch - 0.1, relPitchDeg + patchHalfPitch);

    const cStart = Math.max(0, Math.floor(((minYaw + halfYaw) / yawSpan) * this.fineCols));
    const cEnd = Math.min(this.fineCols - 1, Math.floor(((maxYaw + halfYaw) / yawSpan) * this.fineCols));
    const rStart = Math.max(0, Math.floor((1 - (maxPitch + halfPitch) / pitchSpan) * this.fineRows));
    const rEnd = Math.min(this.fineRows - 1, Math.floor((1 - (minPitch + halfPitch) / pitchSpan) * this.fineRows));

    for (let r = rStart; r <= rEnd; r++) {
      for (let c = cStart; c <= cEnd; c++) {
        this.fineMapped[r * this.fineCols + c] = 1;
      }
    }
  }

  getViewportUnmappedGrid(gridCols = 8, gridRows = 6, fovH = 44, fovV = 24) {
    const cov = this.getSceneCoverage();
    const total = gridCols * gridRows;
    if (cov.optimal || this.cameraFrames < 1) {
      return new Array(total).fill(false);
    }
    const halfYaw = CALIBRATION_YAW_HALF_DEG;
    const halfPitch = CALIBRATION_PITCH_HALF_DEG;
    const curRelYaw = this.latestPose?.relYaw ?? 0;
    const curRelPitch = this.latestPose?.relPitch ?? this.latestPose?.pitchDeg ?? 0;
    const out = new Array(total);
    for (let r = 0; r < gridRows; r++) {
      const v = (r + 0.5) / gridRows;
      const worldPitch = Math.max(
        -halfPitch,
        Math.min(halfPitch - 0.1, curRelPitch + (0.5 - v) * fovV)
      );
      const fr = Math.max(
        0,
        Math.min(
          this.fineRows - 1,
          Math.floor((1 - (worldPitch + halfPitch) / (halfPitch * 2)) * this.fineRows)
        )
      );
      for (let c = 0; c < gridCols; c++) {
        const u = (c + 0.5) / gridCols;
        const worldYaw = Math.max(
          -halfYaw,
          Math.min(halfYaw - 0.1, curRelYaw + (u - 0.5) * fovH)
        );
        const fc = Math.max(
          0,
          Math.min(
            this.fineCols - 1,
            Math.floor(((worldYaw + halfYaw) / (halfYaw * 2)) * this.fineCols)
          )
        );
        out[r * gridCols + c] = this.fineMapped[fr * this.fineCols + fc] === 0;
      }
    }
    return out;
  }

  analyzeSurfacePatch(normX = 0.5, normY = 0.5) {
    const gray = this.latestGray;
    if (!gray) {
      return {
        localContrast: 0,
        horizEdgeRatio: 1,
        brightness: 128,
        sharpnessScore: 0.5
      };
    }
    const w = 48;
    const h = 36;
    const cx = Math.max(4, Math.min(w - 5, Math.round(normX * w)));
    const cy = Math.max(4, Math.min(h - 5, Math.round(normY * h)));
    let gxSum = 0;
    let gySum = 0;
    let lumaSum = 0;
    let count = 0;
    for (let y = cy - 3; y <= cy + 3; y++) {
      for (let x = cx - 3; x <= cx + 3; x++) {
        const c = gray[y * w + x];
        gxSum += Math.abs(c - gray[y * w + x + 1]);
        gySum += Math.abs(c - gray[(y + 1) * w + x]);
        lumaSum += c;
        count++;
      }
    }
    const avgGx = gxSum / count;
    const avgGy = gySum / count;
    const localContrast = avgGx + avgGy;
    const horizEdgeRatio = avgGx > 0.2 ? avgGy / avgGx : 1;
    const brightness = lumaSum / count;
    const sharpnessScore = Math.max(0.1, Math.min(1, localContrast / 22));
    return { localContrast, horizEdgeRatio, brightness, sharpnessScore };
  }

  recordGps(pos) {
    if (!pos?.coords) return;
    const { latitude, longitude, accuracy, altitude, heading, speed } = pos.coords;
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return;
    const now = Date.now();
    const last = this.gpsSamples[this.gpsSamples.length - 1];
    const movedMeters = last
      ? Math.hypot(
          (latitude - last.lat) * 111320,
          (longitude - last.lng) * 111320 * Math.max(0.08, Math.cos((latitude * Math.PI) / 180))
        )
      : Infinity;
    if (!last || now - last.t >= 1200 || movedMeters >= 2.5) {
      this.gpsSamples.push({
        lat: latitude,
        lng: longitude,
        accuracy: accuracy ?? null,
        altitude: altitude ?? null,
        heading: heading ?? null,
        speed: speed ?? null,
        t: now
      });
      if (this.gpsSamples.length > 40) this.gpsSamples.shift();
    }
  }

  recordGyro(alpha, beta, gamma) {
    if (!Number.isFinite(alpha) || !Number.isFinite(beta)) return;
    this.gyroSamples += 1;
    this.latestGyro = { alpha, beta, gamma: gamma || 0, t: Date.now() };
  }

  recordViewPose({
    yawDeg,
    pitchDeg,
    hasCamera = false,
    hasMotion = true,
    poseSource = 'gyro'
  }) {
    if (!Number.isFinite(yawDeg) || !Number.isFinite(pitchDeg)) {
      return this.getSceneCoverage();
    }
    if (!hasMotion) {
      return this.getSceneCoverage();
    }

    const sourceRank = (src) => {
      if (src === 'webxr') return 4;
      if (src === 'fused') return 3;
      if (src === 'gyro') return 2;
      if (src === 'fallback') return 1;
      return 0;
    };

    const incomingRank = sourceRank(poseSource);
    const currentRank = sourceRank(this.anchorYawSource);
    const scannedSoFar = this.scanSectors.filter(Boolean).length;

    const clampedInitPitch = Math.max(-35, Math.min(35, pitchDeg));
    if (this.anchorYawDeg === null) {
      this.anchorYawDeg = yawDeg;
      this.anchorPitchDeg = clampedInitPitch;
      this.anchorYawSource = poseSource;
    } else if (incomingRank > currentRank && scannedSoFar <= 2) {
      // Re-anchor cleanly when real hardware gyro/compass/WebXR initializes after a default 0° pose
      // so users facing East/South/West or holding their phone angled naturally start dead-center.
      const jump = Math.abs(shortestAngleDeltaDeg(yawDeg, this.anchorYawDeg) || 0);
      if (jump > 25 || currentRank <= 1) {
        this.anchorYawDeg = yawDeg;
        this.anchorPitchDeg = clampedInitPitch;
        this.anchorYawSource = poseSource;
        this.scanSectors = new Array(this.scanCols * this.scanRows).fill(false);
        this.fineMapped = new Uint8Array(this.fineCols * this.fineRows);
      } else {
        this.anchorYawSource = poseSource;
      }
    }

    let relYaw = yawDeg - this.anchorYawDeg;
    while (relYaw > 180) relYaw -= 360;
    while (relYaw < -180) relYaw += 360;
    const anchorPitch = this.anchorPitchDeg ?? 0;
    const relPitch = pitchDeg - anchorPitch;

    const maxYawHalf = CALIBRATION_YAW_HALF_DEG;
    const clampedYaw = Math.max(-maxYawHalf, Math.min(maxYawHalf, relYaw));
    const normX = (clampedYaw + maxYawHalf) / (maxYawHalf * 2);
    const col = Math.max(0, Math.min(this.scanCols - 1, Math.floor(normX * this.scanCols)));

    const maxPitchHalf = CALIBRATION_PITCH_HALF_DEG;
    const clampedPitch = Math.max(-maxPitchHalf, Math.min(maxPitchHalf, relPitch));
    // relPitch > 0 is tilting slightly up (row 0), relPitch < 0 is tilting slightly down (row 2)
    const normY = 1 - (clampedPitch + maxPitchHalf) / (maxPitchHalf * 2);
    const row = Math.max(0, Math.min(this.scanRows - 1, Math.floor(normY * this.scanRows)));

    this.latestPose = {
      yawDeg,
      pitchDeg,
      relYaw,
      relPitch,
      col,
      row,
      cursorX: Math.max(0.06, Math.min(0.94, normX)),
      cursorY: Math.max(0.08, Math.min(0.92, normY)),
      t: Date.now()
    };

    const isWebxrPose = Boolean(this.webxrActive || poseSource === 'webxr');
    if (hasCamera && isWebxrPose) {
      this.webxrFrames += 1;
    }
    const isTooDarkScene =
      !isWebxrPose &&
      (this.meanLuminance < 18 || (this.meanLuminance < 28 && this.sceneContrast < 4.2));
    if (
      hasCamera &&
      !isTooDarkScene &&
      (isWebxrPose || this.sceneContrast >= 1.0 || this.cameraFrames >= 2)
    ) {
      this.scanSectors[row * this.scanCols + col] = true;
      this._markFinePatch(relYaw, relPitch);
    }

    return this.getSceneCoverage();
  }

  getRefinedLocation(fallbackLocation = null) {
    if (!this.gpsSamples.length) return fallbackLocation;
    const latest = this.gpsSamples[this.gpsSamples.length - 1];
    const recent = this.gpsSamples.slice(-12);
    const cosLat = Math.max(0.08, Math.cos((latest.lat * Math.PI) / 180));
    const latestAcc =
      Number.isFinite(latest.accuracy) && latest.accuracy > 0 ? latest.accuracy : 12;
    const clusterRadiusM = Math.max(6, Math.min(20, latestAcc * 1.1));

    let wSum = 0;
    let latSum = 0;
    let lngSum = 0;
    let altWSum = 0;
    let altSum = 0;
    let bestAcc = Infinity;

    for (let i = 0; i < recent.length; i++) {
      const s = recent[i];
      // Discard stale GPS samples (>60s older than the latest fix) so returning after a break
      // at a new location is never pulled back toward an older stationary cluster.
      if (
        i < recent.length - 1 &&
        Number.isFinite(latest.t) &&
        Number.isFinite(s.t) &&
        latest.t - s.t > 60000
      ) {
        continue;
      }
      // Discard older stationary samples once the user has walked to a new spot
      // so walking closer to a land sharpens live AR distance immediately.
      const distFromLatestM = Math.hypot(
        (s.lat - latest.lat) * 111320,
        (s.lng - latest.lng) * 111320 * cosLat
      );
      if (distFromLatestM > clusterRadiusM) continue;

      const acc = Number.isFinite(s.accuracy) && s.accuracy > 0 ? s.accuracy : 25;
      if (acc < bestAcc) bestAcc = acc;
      const recencyWeight = 0.5 + ((i + 1) / recent.length) * 0.5;
      const w = recencyWeight / Math.max(9, acc * acc);
      wSum += w;
      latSum += s.lat * w;
      lngSum += s.lng * w;
      if (Number.isFinite(s.altitude)) {
        altWSum += w;
        altSum += s.altitude * w;
      }
    }

    if (wSum <= 0) return fallbackLocation;
    const avgLat = latSum / wSum;
    const avgLng = lngSum / wSum;
    const avgAlt = altWSum > 0 ? altSum / altWSum : (fallbackLocation?.altitude ?? latest.altitude ?? null);

    return {
      ...(fallbackLocation || {}),
      lat: avgLat,
      lng: avgLng,
      altitude: avgAlt,
      accuracy: Number.isFinite(bestAcc) ? Math.min(bestAcc, fallbackLocation?.accuracy ?? bestAcc) : fallbackLocation?.accuracy ?? null,
      altitudeAccuracy: fallbackLocation?.altitudeAccuracy ?? null,
      heading: fallbackLocation?.heading ?? latest.heading ?? null,
      speed: fallbackLocation?.speed ?? latest.speed ?? null
    };
  }

  getSceneCoverage() {
    const scannedCount = this.scanSectors.filter(Boolean).length;
    const targetCount = this.scanTargetCount;
    const sweepProgress = Math.min(1, scannedCount / targetCount);
    const effectiveFrames = this.webxrActive
      ? Math.max(this.cameraFrames, this.webxrFrames)
      : this.cameraFrames;
    const hasCamera = this.webxrActive || effectiveFrames > 0;
    const flowFactor =
      this.webxrActive
        ? 1
        : this.flowTotal >= 2
        ? 1
        : Math.min(0.85, effectiveFrames / 5);
    const gpsBonus = this.gpsSamples.length > 0 ? 1 : 0.6;
    const stability = Math.min(1, flowFactor * 0.7 + gpsBonus * 0.3);

    const rawPct = hasCamera ? Math.round((sweepProgress * 0.88 + stability * 0.12) * 100) : 0;
    const optimal = this.webxrActive
      ? scannedCount >= targetCount
      : scannedCount >= targetCount && this.cameraFrames >= 4;
    const coveragePct = optimal ? 100 : Math.min(99, rawPct);

    // Pick the single nearest unlit tile from the user's current aim so the UI can guide
    // small, effortless wrist nudges instead of forcing wide arm sweeps.
    const curCol = this.latestPose?.col ?? 1;
    const curRow = this.latestPose?.row ?? 1;
    let nextTargetSector = null;
    if (!optimal && hasCamera) {
      let bestScore = Infinity;
      for (let r = 0; r < this.scanRows; r++) {
        for (let c = 0; c < this.scanCols; c++) {
          const idx = r * this.scanCols + c;
          if (this.scanSectors[idx]) continue;
          const dc = c - curCol;
          const dr = r - curRow;
          // Slightly prefer center/horizontal neighbors so users finish with minimal vertical craning
          const centerBias = Math.abs(c - 1.5) * 0.12 + Math.abs(r - 1) * 0.28;
          const score = Math.hypot(dc, dr * 1.15) + centerBias;
          if (score < bestScore) {
            bestScore = score;
            let direction = 'circle';
            if (Math.abs(dc) >= Math.abs(dr) && dc !== 0) {
              direction = dc < 0 ? 'left' : 'right';
            } else if (dr !== 0) {
              direction = dr < 0 ? 'up' : 'down';
            }
            nextTargetSector = { index: idx, row: r, col: c, direction };
          }
        }
      }
    }

    let hint = 'Gently tilt your phone in a small circle';
    if (optimal) {
      hint = 'All set — ready to draw!';
    } else if (!hasCamera) {
      hint = 'Allow camera access to get started';
    } else if (scannedCount <= 1) {
      hint = 'Gently tilt your phone in a small circle';
    } else if (nextTargetSector?.direction === 'left') {
      hint = 'Tilt slightly left ←';
    } else if (nextTargetSector?.direction === 'right') {
      hint = 'Tilt slightly right →';
    } else if (nextTargetSector?.direction === 'up') {
      hint = 'Tilt slightly up ↑';
    } else if (nextTargetSector?.direction === 'down') {
      hint = 'Tilt slightly down ↓';
    } else {
      hint = 'Almost there — hold steady';
    }

    // Visual-inertial local placement precision estimate tightens as angular sweep fills
    const precisionMeters = Math.round((2.4 - sweepProgress * 2.25) * 100) / 100;

    return {
      coveragePct,
      scannedCount,
      targetCount,
      totalSectors: this.scanSectors.length,
      sectors: [...this.scanSectors],
      nextTargetIndex: nextTargetSector ? nextTargetSector.index : -1,
      nextTargetDirection: nextTargetSector ? nextTargetSector.direction : '',
      cursorX: this.latestPose?.cursorX ?? 0.5,
      cursorY: this.latestPose?.cursorY ?? 0.5,
      relYaw: this.latestPose?.relYaw ?? 0,
      relPitch: this.latestPose?.relPitch ?? 0,
      optimal,
      precisionMeters,
      hint
    };
  }

  /**
   * Ultra-lightweight background camera health probe (contrast & luminance only)
   * used while already calibrated to detect lens occlusion / dark stalls without heavy CPU.
   */
  sampleLightHealth(videoEl) {
    if (
      !videoEl ||
      videoEl.readyState < 2 ||
      !videoEl.videoWidth ||
      !videoEl.videoHeight ||
      !this.ctx
    ) {
      return null;
    }
    try {
      this.ctx.drawImage(videoEl, 0, 0, 24, 18);
      const data = this.ctx.getImageData(0, 0, 24, 18).data;
      let lumSum = 0;
      let edgeSum = 0;
      let edgeSamples = 0;
      const gray = new Float32Array(24 * 18);
      for (let i = 0; i < 24 * 18; i += 1) {
        const idx = i * 4;
        const y = 0.299 * data[idx] + 0.587 * data[idx + 1] + 0.114 * data[idx + 2];
        gray[i] = y;
        lumSum += y;
      }
      for (let y = 1; y < 17; y += 2) {
        for (let x = 1; x < 23; x += 2) {
          const c = gray[y * 24 + x];
          edgeSum += Math.abs(c - gray[y * 24 + x + 1]) + Math.abs(c - gray[(y + 1) * 24 + x]);
          edgeSamples += 2;
        }
      }
      const meanLuminance = Math.round(lumSum / (24 * 18));
      const sceneContrast = edgeSamples ? edgeSum / edgeSamples : 0;
      this.meanLuminance = meanLuminance;
      this.horizonLuminance = meanLuminance;
      this.sceneContrast = sceneContrast;
      return { meanLuminance, sceneContrast };
    } catch {
      return null;
    }
  }

  sampleCameraFrame(videoEl) {
    if (
      !videoEl ||
      videoEl.readyState < 2 ||
      !videoEl.videoWidth ||
      !videoEl.videoHeight ||
      !this.ctx
    ) {
      return null;
    }
    const vw = videoEl.videoWidth || 640;
    const vh = videoEl.videoHeight || 480;
    this.cameraResolution = `${vw}x${vh}`;

    try {
      this.ctx.drawImage(videoEl, 0, 0, 48, 36);
    } catch {
      return null;
    }
    const imgData = this.ctx.getImageData(0, 0, 48, 36).data;
    this.cameraFrames += 1;

    // 1. Upper-horizon luminance (top 40% of frame)
    let topLumSum = 0;
    const topRows = 14;
    for (let y = 0; y < topRows; y++) {
      for (let x = 0; x < 48; x++) {
        const idx = (y * 48 + x) * 4;
        topLumSum += 0.299 * imgData[idx] + 0.587 * imgData[idx + 1] + 0.114 * imgData[idx + 2];
      }
    }
    this.horizonLuminance = Math.round(topLumSum / (topRows * 48));

    // Quantized 5-color ambient palette + full-frame luminance + texture contrast check
    const buckets = new Map();
    const gray = new Float32Array(48 * 36);
    let fullLumSum = 0;
    for (let i = 0; i < 48 * 36; i++) {
      const idx = i * 4;
      const r = imgData[idx];
      const g = imgData[idx + 1];
      const b = imgData[idx + 2];
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      gray[i] = luma;
      fullLumSum += luma;
      const qr = Math.min(240, Math.round(r / 32) * 32);
      const qg = Math.min(240, Math.round(g / 32) * 32);
      const qb = Math.min(240, Math.round(b / 32) * 32);
      const hex = `#${[qr, qg, qb].map((n) => n.toString(16).padStart(2, '0')).join('')}`;
      buckets.set(hex, (buckets.get(hex) || 0) + 1);
    }
    this.meanLuminance = Math.round(fullLumSum / (48 * 36));
    let edgeSum = 0;
    let edgeSamples = 0;
    for (let y = 1; y < 35; y += 2) {
      for (let x = 1; x < 47; x += 2) {
        const c = gray[y * 48 + x];
        edgeSum += Math.abs(c - gray[y * 48 + x + 1]) + Math.abs(c - gray[(y + 1) * 48 + x]);
        edgeSamples += 2;
      }
    }
    this.sceneContrast = edgeSamples ? edgeSum / edgeSamples : 0;
    this.latestGray = gray;
    const isTooDarkFrame =
      this.meanLuminance < 18 || (this.meanLuminance < 28 && this.sceneContrast < 4.2);
    if (!isTooDarkFrame && this.latestPose && (this.sceneContrast >= 1.0 || this.cameraFrames >= 2)) {
      this.scanSectors[this.latestPose.row * this.scanCols + this.latestPose.col] = true;
      this._markFinePatch(
        this.latestPose.relYaw,
        this.latestPose.relPitch ?? this.latestPose.pitchDeg
      );
    } else if (!isTooDarkFrame && !this.latestPose && (this.sceneContrast >= 1.0 || this.cameraFrames >= 2)) {
      // Seed center sector cleanly on initial stationary startup frames
      this.scanSectors[this.scanCols + 1] = true;
      this._markFinePatch(0, 0);
    }
    this.ambientPalette = [...buckets.entries()]
      .sort((a, b) => b[1] - a[1])
      .slice(0, 5)
      .map(([hex]) => hex);

    // 3. Compact perceptual dHash (8x8 differences)
    let bits = '';
    for (let y = 0; y < 8; y++) {
      const sy = Math.floor((y / 8) * 36);
      for (let x = 0; x < 8; x++) {
        const sx1 = Math.floor((x / 9) * 48);
        const sx2 = Math.floor(((x + 1) / 9) * 48);
        bits += gray[sy * 48 + sx1] > gray[sy * 48 + sx2] ? '1' : '0';
      }
    }
    let hexHash = '';
    for (let i = 0; i < 64; i += 4) {
      hexHash += parseInt(bits.slice(i, i + 4), 2).toString(16);
    }
    this.visualDHash = hexHash;

    // 4. Optical-flow vs Gyro angular correlation (panning right shifts image left)
    if (this.prevFrame && this.prevGyro && this.latestGyro) {
      let dYaw = this.latestGyro.alpha - this.prevGyro.alpha;
      if (dYaw > 180) dYaw -= 360;
      if (dYaw < -180) dYaw += 360;

      if (Math.abs(dYaw) >= 1.2 && Math.abs(dYaw) <= 35) {
        // Test horizontal shift dx in [-5..5] pixels for best SAD match
        let bestDx = 0;
        let bestSad = Infinity;
        for (let dx = -5; dx <= 5; dx++) {
          let sad = 0;
          let count = 0;
          for (let y = 6; y < 30; y += 2) {
            for (let x = 6; x < 42; x += 2) {
              const nx = x + dx;
              if (nx >= 0 && nx < 48) {
                sad += Math.abs(gray[y * 48 + nx] - this.prevFrame[y * 48 + x]);
                count++;
              }
            }
          }
          const avgSad = count ? sad / count : Infinity;
          if (avgSad < bestSad) {
            bestSad = avgSad;
            bestDx = dx;
          }
        }
        // In Web DeviceOrientation, rotating phone left increases alpha (+dYaw) and shifts scene right (+dx)
        this.flowTotal += 1;
        if ((dYaw > 0 && bestDx >= 0) || (dYaw < 0 && bestDx <= 0)) {
          this.flowMatches += 1;
        }
      }
    }

    this.prevFrame = gray;
    if (this.latestGyro) this.prevGyro = { ...this.latestGyro };
    return this.getSnapshot();
  }

  getOpticalFlowCorrelation() {
    if (this.flowTotal === 0) {
      return this.cameraFrames >= 4 && this.gyroSamples >= 6 ? 0.65 : 0.3;
    }
    return Math.round((this.flowMatches / this.flowTotal) * 1000) / 1000;
  }

  getSnapshot() {
    const coverage = this.getSceneCoverage();
    return {
      gpsSamples: this.gpsSamples,
      gyroSamples: this.gyroSamples,
      cameraFrames: this.cameraFrames,
      opticalFlowCorrelation: this.getOpticalFlowCorrelation(),
      horizonLuminance: this.horizonLuminance,
      meanLuminance: this.meanLuminance,
      ambientPalette: this.ambientPalette,
      visualDHash: this.visualDHash,
      cameraFacingMode: this.cameraFacingMode,
      cameraResolution: this.cameraResolution,
      sculptDurationMs: Date.now() - this.startedAt,
      deviceOrientationSummary: this.latestGyro,
      sceneCoveragePct: coverage.coveragePct,
      scannedSectors: coverage.scannedCount,
      placementPrecisionMeters: coverage.precisionMeters
    };
  }
}
