// @ts-check
/**
 * Collaborative Crowd-Sourced AR Spatial Calibration & Recursive Updating Service
 * (`shared/calibrationIntelligenceService.mjs`).
 *
 * Zero Node-only imports: runs identically on Cloudflare Workers (D1 + private R2) and Node (SQLite).
 *
 * Capabilities:
 *  - Recursively merges multi-user ORB keyframes & architectural room geometry (Harris room corners,
 *    dominant floor-wall boundary angles, floor horizon, vertical wall edges) per location/parcel
 *    with strict monotonic anti-poisoning quality checks.
 *  - Tracks per-location calibration progression (`initial_quality_score -> current_quality_score`,
 *    unique contributors, recursive upgrade cycles, avg reprojection error, WebXR 6-DoF usage).
 *  - Stores bounded, privacy-isolated calibration diagnostic sample images (<= 12 per location,
 *    private R2 `calibration-samples/...`, NEVER public) with detected corner & floor-angle overlays
 *    so admins can inspect real calibration quality per location in Admin Portal & Admin Menu.
 */
import { haversineMeters, looksMobileRequest } from './chatPolicy.mjs';
import { computeSolarPosition, decodeGeohashBounds, encodeGeohash } from '../server/services/pol.mjs';
import {
  LANDMARK_FETCH_MAX_DISTANCE_M,
  LANDMARK_INITIAL_CLAIM_MIN_FEATURES,
  LANDMARK_INITIAL_CLAIM_MIN_RESPONSE,
  LANDMARK_INITIAL_CLAIM_MIN_SPREAD,
  LandmarkServiceError,
  computeAutoThresholdsFromPack,
  computePackQualityMetrics,
  normalizeLightingSlot,
  validateLandmarkPackPayload
} from './landmarkService.mjs';

export const RECURSIVE_MAX_KEYFRAMES_PER_SLOT = 4;
export const RECURSIVE_MAX_TOTAL_KEYFRAMES = 8;
export const MAX_CONSENSUS_CORNERS = 36;
export const MAX_DIAGNOSTIC_SAMPLES_PER_LOCATION = 12;
export const MAX_DRIFT_REPORTS_PER_LOCATION = 40;
export const MAX_DEVICE_PROFILE_BUCKETS = 16;
export const MAX_QUALITY_HISTORY_ENTRIES = 30;
export const RECURSIVE_MIN_YAW_GAP_DEG = 20;
export const RECURSIVE_MIN_QUALITY_UPGRADE_DELTA = 0.05;

const VALID_ZONES = new Set(['ceiling', 'wall', 'floor']);
const VALID_SCENE_KINDS = new Set(['indoor_room', 'semi_indoor', 'outdoor_urban', 'open_scene', 'unknown']);
const VALID_SAMPLE_KINDS = new Set([
  'calibration_lock',
  'low_quality_diagnostic',
  'multi_angle_refinement',
  'interference_diagnostic'
]);

function clampNum(val, min, max, fallback = 0) {
  const n = Number(val);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(min, Math.min(max, n));
}

function roundDec(val, digits = 3) {
  const p = 10 ** digits;
  return Math.round(Number(val || 0) * p) / p;
}

function parseJsonSafe(raw, fallback) {
  if (!raw) return fallback;
  try {
    const parsed = typeof raw === 'string' ? JSON.parse(raw) : raw;
    return parsed ?? fallback;
  } catch {
    return fallback;
  }
}

function normalizeParcelId(raw) {
  return String(raw || '').trim().toUpperCase();
}

function angularDiffDeg(a, b) {
  const d = Math.abs((((Number(a) - Number(b)) % 360) + 540) % 360 - 180);
  return d;
}

async function computeCanonicalDigestHex(obj) {
  const bytes = new TextEncoder().encode(JSON.stringify(obj));
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest), (b) => b.toString(16).padStart(2, '0')).join('');
}

function parseDeviceHintsFromUserAgent(ua = '') {
  const s = String(ua || '');
  let os = '';
  let browser = '';
  let modelHint = '';

  const iosMatch = s.match(/(?:iPhone|iPad|iPod)[^)]*OS\s+(\d+)[_.](\d+)/i);
  const androidMatch = s.match(/Android\s+(\d+(?:\.\d+)?)/i);
  if (iosMatch) {
    os = /iPad/i.test(s) ? `iPadOS ${iosMatch[1]}` : `iOS ${iosMatch[1]}`;
    modelHint = /iPad/i.test(s) ? 'iPad' : 'iPhone';
  } else if (androidMatch) {
    os = `Android ${androidMatch[1]}`;
    const modelM = s.match(/Android\s+[\d.]+;\s*([^;)]+?)(?:\s+Build\/|[;)])/i);
    if (modelM && modelM[1]) {
      const candidate = modelM[1].trim();
      if (candidate && candidate.toLowerCase() !== 'k' && candidate.length <= 42) {
        modelHint = candidate;
      }
    }
  } else if (/Mobile/i.test(s)) {
    os = 'Mobile';
  }

  if (/SamsungBrowser/i.test(s)) browser = 'Samsung Internet';
  else if (/CriOS|Chrome/i.test(s) && !/Edg/i.test(s)) browser = 'Chrome';
  else if (/FxiOS|Firefox/i.test(s)) browser = 'Firefox';
  else if (/EdgA|EdgiOS|Edg/i.test(s)) browser = 'Edge';
  else if (/Safari/i.test(s)) browser = 'Safari';

  return { os, browser, modelHint };
}

/**
 * Sanitizes camera pose (pitch/roll/FOV), OS/browser/device hints, and sensor capability flags
 * into privacy-safe structured telemetry with no raw UA or PII leakage.
 */
export function sanitizeCalibrationDeviceProfile(deviceProfile = {}, sessionMetrics = {}, userAgent = '') {
  const dp = deviceProfile && typeof deviceProfile === 'object' ? deviceProfile : {};
  const sm = sessionMetrics && typeof sessionMetrics === 'object' ? sessionMetrics : {};
  const uaHints = parseDeviceHintsFromUserAgent(userAgent);

  const pitchRaw = sm.cameraPitchDeg ?? dp.cameraPitchDeg ?? sm.pitchDeg ?? dp.pitchDeg;
  const rollRaw = sm.cameraRollDeg ?? dp.cameraRollDeg ?? sm.rollDeg ?? dp.rollDeg;
  const fovRaw = sm.cameraFovDeg ?? dp.cameraFovDeg ?? dp.fovDeg ?? sm.fovDeg;

  const cameraPitchDeg =
    pitchRaw !== null && pitchRaw !== undefined && Number.isFinite(Number(pitchRaw))
      ? roundDec(clampNum(pitchRaw, -90, 90, 0), 1)
      : null;
  const cameraRollDeg =
    rollRaw !== null && rollRaw !== undefined && Number.isFinite(Number(rollRaw))
      ? roundDec(clampNum(rollRaw, -180, 180, 0), 1)
      : null;
  const cameraFovDeg =
    fovRaw !== null && fovRaw !== undefined && Number.isFinite(Number(fovRaw))
      ? roundDec(clampNum(fovRaw, 25, 130, 60), 1)
      : null;

  const deviceOs = String(dp.os || dp.deviceOs || uaHints.os || '').trim().slice(0, 32);
  const deviceBrowser = String(dp.browser || dp.deviceBrowser || uaHints.browser || '').trim().slice(0, 32);
  const deviceModelHint = String(dp.modelHint || dp.deviceModelHint || uaHints.modelHint || '')
    .trim()
    .replace(/[^\w\s.+/-]/g, '')
    .slice(0, 48);

  const capsIn = dp.sensors && typeof dp.sensors === 'object' ? dp.sensors : dp;
  const webxrSupported = Boolean(capsIn.webxrSupported ?? dp.webxrSupported);
  const webxrActive = Boolean(sm.webxrActive ?? capsIn.webxrActive ?? dp.webxrActive);
  const relativeOrientation = Boolean(capsIn.relativeOrientation ?? dp.relativeOrientation);
  const absoluteOrientation = Boolean(capsIn.absoluteOrientation ?? dp.absoluteOrientation);
  const webkitCompass = Boolean(capsIn.webkitCompass ?? dp.webkitCompass);
  const deviceMotion = Boolean(capsIn.deviceMotion ?? dp.deviceMotion);
  const cameraWidth = Number.isFinite(Number(dp.cameraWidth))
    ? Math.max(0, Math.min(8192, Math.round(Number(dp.cameraWidth))))
    : null;
  const cameraHeight = Number.isFinite(Number(dp.cameraHeight))
    ? Math.max(0, Math.min(8192, Math.round(Number(dp.cameraHeight))))
    : null;
  const cameraFacingMode = String(dp.cameraFacingMode || '').trim().slice(0, 24);
  const sensorQuality = String(sm.sensorQuality || dp.sensorQuality || '').trim().slice(0, 24);

  const sensorCapabilities = {
    webxrSupported,
    webxrActive,
    relativeOrientation,
    absoluteOrientation,
    webkitCompass,
    deviceMotion,
    ...(cameraWidth ? { cameraWidth } : {}),
    ...(cameraHeight ? { cameraHeight } : {}),
    ...(cameraFacingMode ? { cameraFacingMode } : {}),
    ...(cameraFovDeg !== null ? { cameraFovDeg } : {}),
    ...(sensorQuality ? { sensorQuality } : {})
  };

  const sensorTag = webxrActive
    ? 'WebXR'
    : webxrSupported
      ? 'WebXR-Capable'
      : relativeOrientation
        ? 'RelOrient'
        : webkitCompass
          ? 'WebKitCompass'
          : 'Gyro';

  const summaryParts = [
    deviceOs || 'Mobile',
    deviceBrowser || '',
    deviceModelHint || '',
    cameraFovDeg !== null ? `FOV ${Math.round(cameraFovDeg)}°` : '',
    sensorTag
  ].filter(Boolean);

  const deviceSummary = summaryParts.join(' · ').slice(0, 140);
  const osFamily = deviceOs.split(/\s+/)[0] || 'Mobile';
  const deviceBucketKey = [osFamily, deviceBrowser || 'Browser', sensorTag].join(' · ').slice(0, 64);

  return {
    cameraPitchDeg,
    cameraRollDeg,
    cameraFovDeg,
    deviceOs,
    deviceBrowser,
    deviceModelHint,
    sensorCapabilities,
    deviceSummary,
    deviceBucketKey
  };
}

function mergeDeviceProfilesMap(
  prevMap,
  deviceInfo,
  { webxrActive = false, yawDriftDegPerMin = null, trackingLossCount = 0, now = new Date().toISOString() } = {}
) {
  const base = prevMap && typeof prevMap === 'object' && !Array.isArray(prevMap) ? { ...prevMap } : {};
  const key = String(deviceInfo?.deviceBucketKey || 'Mobile · Browser · Gyro').slice(0, 64);
  const existing = base[key] && typeof base[key] === 'object' ? base[key] : {};

  const prevCount = Number(existing.count || 0);
  const nextCount = prevCount + 1;
  const prevFovSamples = Number(existing.fovSamples || 0);
  const hasFov = deviceInfo?.cameraFovDeg !== null && deviceInfo?.cameraFovDeg !== undefined;
  const nextFovSamples = prevFovSamples + (hasFov ? 1 : 0);
  const nextAvgFov = hasFov
    ? roundDec(
        (Number(existing.avgFovDeg || 0) * Math.min(25, prevFovSamples) + Number(deviceInfo.cameraFovDeg)) /
          (Math.min(25, prevFovSamples) + 1),
        1
      )
    : existing.avgFovDeg ?? null;

  const prevDriftSamples = Number(existing.driftSamples || 0);
  const hasDrift = yawDriftDegPerMin !== null && yawDriftDegPerMin !== undefined && Number.isFinite(Number(yawDriftDegPerMin));
  const nextDriftSamples = prevDriftSamples + (hasDrift ? 1 : 0);
  const nextAvgDrift = hasDrift
    ? roundDec(
        (Number(existing.avgYawDriftDegPerMin || 0) * Math.min(25, prevDriftSamples) + Number(yawDriftDegPerMin)) /
          (Math.min(25, prevDriftSamples) + 1),
        2
      )
    : existing.avgYawDriftDegPerMin ?? null;

  base[key] = {
    count: nextCount,
    os: deviceInfo?.deviceOs || existing.os || '',
    browser: deviceInfo?.deviceBrowser || existing.browser || '',
    modelHint: deviceInfo?.deviceModelHint || existing.modelHint || '',
    webxrCount: Number(existing.webxrCount || 0) + (webxrActive ? 1 : 0),
    webxrSupported: Boolean(existing.webxrSupported || deviceInfo?.sensorCapabilities?.webxrSupported),
    relativeOrientation: Boolean(
      existing.relativeOrientation || deviceInfo?.sensorCapabilities?.relativeOrientation
    ),
    avgFovDeg: nextAvgFov,
    fovSamples: nextFovSamples,
    avgYawDriftDegPerMin: nextAvgDrift,
    driftSamples: nextDriftSamples,
    trackingLosses: Number(existing.trackingLosses || 0) + Math.max(0, Number(trackingLossCount || 0)),
    lastSeenAt: now
  };

  const entries = Object.entries(base);
  if (entries.length > MAX_DEVICE_PROFILE_BUCKETS) {
    entries.sort((a, b) => Number(b[1]?.count || 0) - Number(a[1]?.count || 0));
    return Object.fromEntries(entries.slice(0, MAX_DEVICE_PROFILE_BUCKETS));
  }
  return base;
}

/**
 * Sanitizes a single keyframe's extracted structural room geometry (corners, floor angle,
 * floor horizon, vertical edges, indoor classification).
 */
export function sanitizeStructuralGeometry(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const rawCorners = Array.isArray(raw.corners) ? raw.corners : [];
  const corners = rawCorners
    .slice(0, 16)
    .map((c) => {
      const u = clampNum(c?.u, 0, 1, NaN);
      const v = clampNum(c?.v, 0, 1, NaN);
      if (!Number.isFinite(u) || !Number.isFinite(v)) return null;
      const zone = VALID_ZONES.has(String(c?.zone || '').toLowerCase())
        ? String(c.zone).toLowerCase()
        : v < 0.3
          ? 'ceiling'
          : v > 0.68
            ? 'floor'
            : 'wall';
      return {
        u: roundDec(u, 3),
        v: roundDec(v, 3),
        zone,
        yawSector: Math.max(0, Math.min(11, Math.round(Number(c?.yawSector ?? 0)) % 12)),
        strength: roundDec(clampNum(c?.strength, 0, 100, 10), 1),
        angleDeg: roundDec(clampNum(c?.angleDeg, -90, 90, 0), 1)
      };
    })
    .filter(Boolean);

  const floorAngleRaw = raw.floorAngleDeg;
  const floorAngleDeg =
    floorAngleRaw !== null && floorAngleRaw !== undefined && Number.isFinite(Number(floorAngleRaw))
      ? roundDec(clampNum(floorAngleRaw, -75, 75, 0), 1)
      : null;

  const floorLineRaw = raw.floorLineAngleDeg;
  const floorLineAngleDeg =
    floorLineRaw !== null && floorLineRaw !== undefined && Number.isFinite(Number(floorLineRaw))
      ? roundDec(clampNum(floorLineRaw, -60, 60, 0), 1)
      : null;

  const floorHorizonRaw = raw.floorHorizonV;
  const floorHorizonV =
    floorHorizonRaw !== null &&
    floorHorizonRaw !== undefined &&
    Number.isFinite(Number(floorHorizonRaw))
      ? roundDec(clampNum(floorHorizonRaw, 0.3, 1.0, 0.72), 3)
      : null;

  const floorPlaneConfidence = roundDec(clampNum(raw.floorPlaneConfidence, 0, 1, 0), 3);
  const verticalEdgeStrength = roundDec(clampNum(raw.verticalEdgeStrength, 0, 1, 0), 3);
  const horizontalEdgeStrength = roundDec(clampNum(raw.horizontalEdgeStrength, 0, 1, 0), 3);
  const cameraRollResidualDeg = roundDec(clampNum(raw.cameraRollResidualDeg, -45, 45, 0), 1);
  const indoorLikelihood = roundDec(clampNum(raw.indoorLikelihood, 0, 1, 0), 3);
  const sceneKind = VALID_SCENE_KINDS.has(String(raw.sceneKind || '').toLowerCase())
    ? String(raw.sceneKind).toLowerCase()
    : indoorLikelihood >= 0.62
      ? 'indoor_room'
      : indoorLikelihood >= 0.45
        ? 'semi_indoor'
        : 'unknown';

  const cornerSpread = roundDec(clampNum(raw.cornerSpread, 0, 1, corners.length > 0 ? Math.min(1, corners.length / 12) : 0), 3);
  const cornerQuality = roundDec(clampNum(raw.cornerQuality, 0, 1, 0), 3);

  return {
    cornerCount: corners.length,
    cornerSpread,
    cornerQuality,
    corners,
    verticalEdgeStrength,
    horizontalEdgeStrength,
    cameraRollResidualDeg,
    floorLineAngleDeg,
    floorAngleDeg,
    floorHorizonV,
    floorPlaneConfidence,
    indoorLikelihood,
    sceneKind
  };
}

/**
 * Computes a deterministic 0..1 composite quality score for a single keyframe factoring in:
 * ORB descriptor density, spatial grid spread, FAST corner response, architectural room corner
 * quality, floor-plane confidence, and True-North heading calibration.
 */
export function computeKeyframeCompositeScore(kf) {
  const feats = Array.isArray(kf?.features) ? kf.features : [];
  const occupied = new Set();
  let respSum = 0;
  for (const f of feats) {
    respSum += Math.max(0, Number(f?.response || 0));
    const u = clampNum(f?.u, 0, 0.9999, 0);
    const v = clampNum(f?.v, 0, 0.9999, 0);
    occupied.add(`${Math.floor(u * 4)}:${Math.floor(v * 3)}`);
  }
  const densityScore = Math.min(1, feats.length / 28);
  const spreadScore = Math.min(1, occupied.size / 9);
  const avgResp = feats.length > 0 ? respSum / feats.length : 0;
  const respScore = Math.min(1, Math.max(0, (avgResp - 26) / 46));
  const struct = kf?.structural && typeof kf.structural === 'object' ? kf.structural : null;
  const cornerScore = struct ? clampNum(struct.cornerQuality, 0, 1, 0) : 0;
  const floorScore = struct ? clampNum(struct.floorPlaneConfidence, 0, 1, 0) : 0;
  const trueNorthBonus = String(kf?.headingFrame || '').toLowerCase() === 'true-north' ? 1 : 0;

  return roundDec(
    Math.max(
      0,
      Math.min(
        1,
        0.3 * densityScore +
          0.22 * spreadScore +
          0.14 * respScore +
          0.16 * cornerScore +
          0.08 * floorScore +
          0.1 * trueNorthBonus
      )
    ),
    3
  );
}

/**
 * Computes overall collaborative calibration quality score (0..1) for a location from its
 * merged ORB keyframes + crowd-fused room geometry.
 */
export function computeCollaborativeLocationQuality(keyframes = [], structuralProfile = null) {
  const auto = computeAutoThresholdsFromPack(keyframes);
  const list = Array.isArray(keyframes) ? keyframes : [];
  const trueNorthRatio =
    list.length > 0
      ? list.filter((kf) => String(kf?.headingFrame || '').toLowerCase() === 'true-north').length /
        list.length
      : 0;
  const cornerScore = structuralProfile
    ? Math.min(1, Number(structuralProfile.cornerCount || 0) / 14)
    : 0;
  const floorScore = structuralProfile
    ? clampNum(structuralProfile.floorPlaneConfidence, 0, 1, 0)
    : 0;
  const dualSlotBonus = (auto.metrics.lightingSlots?.length || 0) >= 2 ? 1 : 0;

  const combined =
    0.58 * auto.qualityScore +
    0.16 * cornerScore +
    0.1 * floorScore +
    0.1 * trueNorthRatio +
    0.06 * dualSlotBonus;

  return {
    qualityScore: roundDec(Math.max(0, Math.min(1, combined)), 3),
    orbQualityScore: auto.qualityScore,
    autoMinOrbInliers: auto.autoMinOrbInliers,
    autoMaxReprojErrPx: auto.autoMaxReprojErrPx,
    metrics: auto.metrics,
    trueNorthCount: list.filter((kf) => String(kf?.headingFrame || '').toLowerCase() === 'true-north').length
  };
}

/**
 * Recursively fuses multi-user structural room geometry (recurring room corners, floor-wall
 * boundary angle, floor horizon, vertical wall edges, indoor likelihood).
 * Permanent architectural corners accumulate higher `observationCount` across distinct users
 * while transient foreground clutter naturally decays out of the top 36 consensus corners.
 */
export function mergeStructuralProfiles(
  existingProfile = null,
  incomingStructuralList = [],
  { floorOffsetMeters = null, priorContributions = 0 } = {}
) {
  const existingCorners = Array.isArray(existingProfile?.consensusCorners)
    ? existingProfile.consensusCorners.map((c) => ({ ...c }))
    : [];

  const validIncoming = (Array.isArray(incomingStructuralList) ? incomingStructuralList : [])
    .map((s) => sanitizeStructuralGeometry(s))
    .filter(Boolean);

  if (validIncoming.length === 0 && existingProfile) {
    return existingProfile;
  }

  // Merge room corners into spatial clusters (same zone + nearby yawSector + distance <= 0.09)
  for (const s of validIncoming) {
    for (const c of s.corners || []) {
      let matched = null;
      let bestDist = 0.095;
      for (const ec of existingCorners) {
        if (ec.zone !== c.zone) continue;
        const secDiff = Math.min(
          Math.abs(Number(ec.yawSector || 0) - Number(c.yawSector || 0)),
          12 - Math.abs(Number(ec.yawSector || 0) - Number(c.yawSector || 0))
        );
        if (secDiff > 1) continue;
        const d = Math.hypot(Number(ec.u) - c.u, Number(ec.v) - c.v);
        if (d < bestDist) {
          bestDist = d;
          matched = ec;
        }
      }
      if (matched) {
        const n = Math.min(50, Number(matched.observationCount || 1));
        const nextN = n + 1;
        matched.u = roundDec((Number(matched.u) * n + c.u) / nextN, 3);
        matched.v = roundDec((Number(matched.v) * n + c.v) / nextN, 3);
        matched.strength = roundDec((Number(matched.strength) * n + c.strength) / nextN, 1);
        matched.angleDeg = roundDec((Number(matched.angleDeg) * n + c.angleDeg) / nextN, 1);
        matched.observationCount = nextN;
      } else {
        existingCorners.push({
          u: c.u,
          v: c.v,
          zone: c.zone,
          yawSector: c.yawSector,
          strength: c.strength,
          angleDeg: c.angleDeg,
          observationCount: 1
        });
      }
    }
  }

  existingCorners.sort((a, b) => {
    const scoreA = Number(a.observationCount || 1) * 1.6 + Number(a.strength || 0) * 0.025;
    const scoreB = Number(b.observationCount || 1) * 1.6 + Number(b.strength || 0) * 0.025;
    return scoreB - scoreA;
  });
  const consensusCorners = existingCorners.slice(0, MAX_CONSENSUS_CORNERS);

  const wPrev = Math.min(18, Math.max(0, Number(priorContributions || 0)));
  const blendEma = (prevVal, incomingVals) => {
    const clean = incomingVals.filter((x) => x !== null && x !== undefined && Number.isFinite(Number(x)));
    if (clean.length === 0) return prevVal ?? null;
    const avgInc = clean.reduce((a, b) => a + Number(b), 0) / clean.length;
    if (prevVal === null || prevVal === undefined || !Number.isFinite(Number(prevVal)) || wPrev <= 0) {
      return avgInc;
    }
    return (Number(prevVal) * wPrev + avgInc) / (wPrev + 1);
  };

  // Weight floor angle/horizon strictly from samples that detected a floor edge
  const floorSamples = validIncoming.filter(
    (s) => s.floorAngleDeg !== null && s.floorPlaneConfidence >= 0.12
  );
  const nextFloorAngle = blendEma(
    existingProfile?.floorAngleDeg ?? null,
    floorSamples.map((s) => s.floorAngleDeg)
  );
  const nextFloorHorizonV = blendEma(
    existingProfile?.floorHorizonV ?? null,
    floorSamples.map((s) => s.floorHorizonV)
  );
  const rawFloorConf = blendEma(
    existingProfile?.floorPlaneConfidence ?? 0,
    validIncoming.map((s) => s.floorPlaneConfidence)
  );
  // Multi-user corroboration boosts floor plane confidence slightly up to 0.98
  const corroborationBoost =
    floorSamples.length > 0 && existingProfile?.floorAngleDeg !== null && existingProfile?.floorAngleDeg !== undefined
      ? Math.min(0.12, 0.03 * Math.min(4, wPrev + 1))
      : 0;
  const nextFloorConf = roundDec(
    Math.max(0, Math.min(0.98, Number(rawFloorConf || 0) + corroborationBoost)),
    3
  );

  const nextVerticalEdge = roundDec(
    clampNum(
      blendEma(
        existingProfile?.verticalEdgeStrength ?? 0,
        validIncoming.map((s) => s.verticalEdgeStrength)
      ),
      0,
      1,
      0
    ),
    3
  );
  const nextRollResidual = roundDec(
    clampNum(
      blendEma(
        existingProfile?.cameraRollResidualDeg ?? 0,
        validIncoming.map((s) => s.cameraRollResidualDeg)
      ),
      -45,
      45,
      0
    ),
    1
  );
  const nextIndoorLikelihood = roundDec(
    clampNum(
      blendEma(
        existingProfile?.indoorLikelihood ?? 0,
        validIncoming.map((s) => s.indoorLikelihood)
      ),
      0,
      1,
      0
    ),
    3
  );

  const existingFloorOffset =
    existingProfile &&
    existingProfile.consensusFloorOffsetM !== null &&
    existingProfile.consensusFloorOffsetM !== undefined &&
    Number(existingProfile.consensusFloorOffsetM) !== 0
      ? Number(existingProfile.consensusFloorOffsetM)
      : null;
  const nextFloorOffsetM =
    floorOffsetMeters !== null &&
    floorOffsetMeters !== undefined &&
    Number.isFinite(Number(floorOffsetMeters))
      ? roundDec(
          clampNum(blendEma(existingFloorOffset, [Number(floorOffsetMeters)]), -30, 30, 0),
          2
        )
      : roundDec(Number(existingProfile?.consensusFloorOffsetM || 0), 2);

  let sceneKind = String(existingProfile?.sceneKind || 'unknown');
  if (nextIndoorLikelihood >= 0.6 && nextVerticalEdge >= 0.2) {
    sceneKind = 'indoor_room';
  } else if (nextIndoorLikelihood >= 0.44) {
    sceneKind = 'semi_indoor';
  } else if (nextVerticalEdge >= 0.18 || consensusCorners.length >= 6) {
    sceneKind = 'outdoor_urban';
  } else if (validIncoming.length > 0) {
    sceneKind = validIncoming[0].sceneKind || 'open_scene';
  }

  return {
    sceneKind,
    indoorLikelihood: nextIndoorLikelihood,
    cornerCount: consensusCorners.length,
    consensusCorners,
    floorAngleDeg: nextFloorAngle !== null ? roundDec(nextFloorAngle, 1) : null,
    floorHorizonV: nextFloorHorizonV !== null ? roundDec(nextFloorHorizonV, 3) : null,
    floorPlaneConfidence: nextFloorConf,
    consensusFloorOffsetM: nextFloorOffsetM,
    verticalEdgeStrength: nextVerticalEdge,
    cameraRollResidualDeg: nextRollResidual
  };
}

/**
 * Recursively merges incoming visitor/owner keyframes into an existing dual-lighting anchor pack.
 * Guarantees monotonic quality improvement:
 *  1. Adds uncovered viewing angles (`>= 20°` yaw gap) up to `maxPerSlot` per lighting slot.
 *  2. Upgrades legacy uncalibrated keyframes (`headingFrame !== 'true-north'`) when a calibrated
 *     `true-north` keyframe arrives at the same viewing angle.
 *  3. Upgrades keyframes missing room structural geometry (`corners` / `floorAngle`) or whose
 *     composite score is beaten by `>= +0.05`.
 *  4. Never downgrades an existing stronger calibrated angle.
 */
export function mergeKeyframesRecursively(
  existingKeyframes = [],
  incomingKeyframes = [],
  { maxPerSlot = RECURSIVE_MAX_KEYFRAMES_PER_SLOT, maxTotal = RECURSIVE_MAX_TOTAL_KEYFRAMES } = {}
) {
  const bySlot = {
    daylight: [],
    lowlight: []
  };

  for (const kf of Array.isArray(existingKeyframes) ? existingKeyframes : []) {
    const slot = normalizeLightingSlot(kf?.lightingTag, 'daylight');
    if (bySlot[slot].length < maxPerSlot) {
      bySlot[slot].push({ ...kf, lightingTag: slot });
    }
  }

  let promotedCount = 0;

  for (const inc of Array.isArray(incomingKeyframes) ? incomingKeyframes : []) {
    const slot = normalizeLightingSlot(inc?.lightingTag, 'daylight');
    const slotList = bySlot[slot];
    const incScore = computeKeyframeCompositeScore(inc);
    const incTrueNorth = String(inc?.headingFrame || '').toLowerCase() === 'true-north';
    const incHasStruct = Boolean(inc?.structural?.cornerCount > 0 || inc?.structural?.floorPlaneConfidence > 0.12);

    // Find closest existing keyframe by yaw within this lighting slot
    let closestIdx = -1;
    let closestDiff = Infinity;
    for (let i = 0; i < slotList.length; i += 1) {
      const diff = angularDiffDeg(slotList[i].yawOffsetDeg, inc.yawOffsetDeg);
      if (diff < closestDiff) {
        closestDiff = diff;
        closestIdx = i;
      }
    }

    // 1. Add directly if slot has capacity and viewing angle adds new multi-angle coverage
    if (slotList.length < maxPerSlot && (closestIdx === -1 || closestDiff >= RECURSIVE_MIN_YAW_GAP_DEG)) {
      slotList.push({ ...inc, lightingTag: slot });
      promotedCount += 1;
      continue;
    }

    // 2. Otherwise evaluate replacing closest matching angle (or weakest if slot full)
    let targetIdx = closestIdx;
    if (targetIdx === -1 || (closestDiff >= RECURSIVE_MIN_YAW_GAP_DEG && slotList.length >= maxPerSlot)) {
      let weakestIdx = 0;
      let weakestScore = Infinity;
      for (let i = 0; i < slotList.length; i += 1) {
        const s = computeKeyframeCompositeScore(slotList[i]);
        if (s < weakestScore) {
          weakestScore = s;
          weakestIdx = i;
        }
      }
      targetIdx = weakestIdx;
    }

    const cur = slotList[targetIdx];
    const curScore = computeKeyframeCompositeScore(cur);
    const curTrueNorth = String(cur?.headingFrame || '').toLowerCase() === 'true-north';
    const curHasStruct = Boolean(cur?.structural?.cornerCount > 0 || cur?.structural?.floorPlaneConfidence > 0.12);

    const upgradesLegacyHeading = !curTrueNorth && incTrueNorth && incScore >= curScore * 0.85;
    const upgradesMissingStructure = !curHasStruct && incHasStruct && incScore >= curScore * 0.92;
    const strictlyBetterQuality = incScore >= curScore + RECURSIVE_MIN_QUALITY_UPGRADE_DELTA;

    if (upgradesLegacyHeading || upgradesMissingStructure || strictlyBetterQuality) {
      slotList[targetIdx] = { ...inc, lightingTag: slot };
      promotedCount += 1;
    }
  }

  const mergedKeyframes = [...bySlot.daylight, ...bySlot.lowlight]
    .slice(0, maxTotal)
    .map((kf, idx) => ({
      ...kf,
      keyframeIndex: idx
    }));

  const featureCount = mergedKeyframes.reduce(
    (sum, kf) => sum + (Array.isArray(kf.features) ? kf.features.length : 0),
    0
  );
  const lightingSlots = [];
  if (bySlot.daylight.length > 0) lightingSlots.push('daylight');
  if (bySlot.lowlight.length > 0) lightingSlots.push('lowlight');

  return {
    mergedKeyframes,
    promotedCount,
    featureCount,
    lightingSlots
  };
}

/**
 * Formats a `parcel_spatial_calibrations` DB row into a reusable client `structuralProfile`.
 */
export function formatStructuralProfileFromRow(row) {
  if (!row) return null;
  const consensusCorners = parseJsonSafe(row.consensus_corners_json, []);
  return {
    locationKey: row.location_key || row.parcel_id || '',
    parcelId: row.parcel_id || '',
    geohash: row.geohash || '',
    sceneKind: row.scene_kind || 'unknown',
    indoorLikelihood: Number(row.indoor_likelihood || 0),
    cornerCount: Number(row.corner_count || consensusCorners.length || 0),
    consensusCorners: Array.isArray(consensusCorners) ? consensusCorners : [],
    floorAngleDeg:
      row.floor_angle_deg === null || row.floor_angle_deg === undefined
        ? null
        : Number(row.floor_angle_deg),
    floorHorizonV:
      row.floor_horizon_v === null || row.floor_horizon_v === undefined
        ? null
        : Number(row.floor_horizon_v),
    floorPlaneConfidence: Number(row.floor_plane_confidence || 0),
    consensusFloorOffsetM: Number(row.consensus_floor_offset_m || 0),
    verticalEdgeStrength: Number(row.vertical_edge_strength || 0),
    cameraRollResidualDeg: Number(row.camera_roll_residual_deg || 0),
    currentQualityScore: Number(row.current_quality_score || 0),
    initialQualityScore: Number(row.initial_quality_score || 0),
    qualityDelta: Number(row.quality_delta || 0),
    uniqueContributorsCount: Number(row.unique_contributors_count || 0),
    recursiveUpdatesCount: Number(row.recursive_updates_count || 0),
    sampleImageCount: Number(row.sample_image_count || 0),
    lastUpdatedAt: row.last_updated_at || ''
  };
}

/**
 * Synchronizes a direct owner/contributor `saveParcelLandmarkAnchor` write into
 * `parcel_spatial_calibrations` so Admin Portal always sees baseline calibration locations.
 */
export async function syncSpatialCalibrationFromAnchorSave(
  db,
  { parcelId, geohash = '', user = null, keyframes = [], locationLabel = '' } = {}
) {
  const cleanId = normalizeParcelId(parcelId);
  if (!db || !cleanId) return null;
  try {
    const existing = await db.get(
      'SELECT * FROM parcel_spatial_calibrations WHERE location_key = ?',
      [cleanId]
    );
    const cleanGeo7 = String(geohash || '').trim().toLowerCase().slice(0, 7);
    const preMintFallback =
      !existing && cleanGeo7.length >= 7
        ? await db
            .get('SELECT * FROM parcel_spatial_calibrations WHERE location_key = ? LIMIT 1', [
              `GEO:${cleanGeo7.toUpperCase()}`
            ])
            .catch(() => null)
        : null;
    const incomingStructs = (keyframes || [])
      .map((kf) => kf?.structural)
      .filter(Boolean);
    const existingProfile = existing
      ? formatStructuralProfileFromRow(existing)
      : preMintFallback
        ? formatStructuralProfileFromRow(preMintFallback)
        : null;
    const mergedStruct = mergeStructuralProfiles(existingProfile, incomingStructs, {
      priorContributions: Number(existing?.accepted_contributions_count || 0)
    });
    const quality = computeCollaborativeLocationQuality(keyframes, mergedStruct);
    const now = new Date().toISOString();
    const contributors = parseJsonSafe(existing?.contributors_json, []);
    const contribSet = new Set(Array.isArray(contributors) ? contributors : []);
    if (user?.id) contribSet.add(String(user.id));
    const contribArr = Array.from(contribSet).slice(-500);
    const initQ = existing ? Number(existing.initial_quality_score || quality.qualityScore) : quality.qualityScore;
    const deltaQ = roundDec(quality.qualityScore - initQ, 3);
    const history = parseJsonSafe(existing?.quality_history_json, []);
    const nextHistory = [
      ...(Array.isArray(history) ? history : []),
      {
        at: now,
        qualityScore: quality.qualityScore,
        contributors: contribArr.length,
        corners: mergedStruct?.cornerCount || 0,
        floorConfidence: mergedStruct?.floorPlaneConfidence || 0,
        promotedKeyframes: keyframes.length,
        source: 'anchor_save'
      }
    ].slice(-MAX_QUALITY_HISTORY_ENTRIES);

    const resolvedLabel =
      locationLabel ||
      existing?.location_label ||
      (await resolveLocationLabel(db, cleanId));

    await db.run(
      `INSERT INTO parcel_spatial_calibrations (
        location_key, parcel_id, geohash, location_label, scene_kind, indoor_likelihood,
        initial_quality_score, current_quality_score, quality_delta,
        recursive_updates_count, total_contributions_count, accepted_contributions_count,
        rejected_contributions_count, unique_contributors_count, contributors_json,
        consensus_corners_json, corner_count, floor_angle_deg, floor_horizon_v,
        floor_plane_confidence, consensus_floor_offset_m, vertical_edge_strength,
        camera_roll_residual_deg, true_north_keyframes_count, lighting_slots_json,
        quality_history_json, first_calibrated_at, last_updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(location_key) DO UPDATE SET
        geohash = COALESCE(NULLIF(excluded.geohash, ''), parcel_spatial_calibrations.geohash),
        location_label = COALESCE(NULLIF(excluded.location_label, ''), parcel_spatial_calibrations.location_label),
        scene_kind = excluded.scene_kind,
        indoor_likelihood = excluded.indoor_likelihood,
        current_quality_score = excluded.current_quality_score,
        quality_delta = ROUND(excluded.current_quality_score - parcel_spatial_calibrations.initial_quality_score, 3),
        recursive_updates_count = parcel_spatial_calibrations.recursive_updates_count + 1,
        total_contributions_count = parcel_spatial_calibrations.total_contributions_count + 1,
        accepted_contributions_count = parcel_spatial_calibrations.accepted_contributions_count + 1,
        unique_contributors_count = excluded.unique_contributors_count,
        contributors_json = excluded.contributors_json,
        consensus_corners_json = excluded.consensus_corners_json,
        corner_count = excluded.corner_count,
        floor_angle_deg = excluded.floor_angle_deg,
        floor_horizon_v = excluded.floor_horizon_v,
        floor_plane_confidence = excluded.floor_plane_confidence,
        consensus_floor_offset_m = excluded.consensus_floor_offset_m,
        vertical_edge_strength = excluded.vertical_edge_strength,
        camera_roll_residual_deg = excluded.camera_roll_residual_deg,
        true_north_keyframes_count = excluded.true_north_keyframes_count,
        lighting_slots_json = excluded.lighting_slots_json,
        quality_history_json = excluded.quality_history_json,
        last_updated_at = excluded.last_updated_at`,
      [
        cleanId,
        cleanId,
        String(geohash || ''),
        resolvedLabel,
        mergedStruct?.sceneKind || 'unknown',
        Number(mergedStruct?.indoorLikelihood || 0),
        initQ,
        quality.qualityScore,
        deltaQ,
        existing ? Number(existing.recursive_updates_count || 0) + 1 : 1,
        existing ? Number(existing.total_contributions_count || 0) + 1 : 1,
        existing ? Number(existing.accepted_contributions_count || 0) + 1 : 1,
        Number(existing?.rejected_contributions_count || 0),
        contribArr.length,
        JSON.stringify(contribArr),
        JSON.stringify(mergedStruct?.consensusCorners || []),
        Number(mergedStruct?.cornerCount || 0),
        mergedStruct?.floorAngleDeg ?? null,
        mergedStruct?.floorHorizonV ?? null,
        Number(mergedStruct?.floorPlaneConfidence || 0),
        Number(mergedStruct?.consensusFloorOffsetM || 0),
        Number(mergedStruct?.verticalEdgeStrength || 0),
        Number(mergedStruct?.cameraRollResidualDeg || 0),
        Number(quality.trueNorthCount || 0),
        JSON.stringify(quality.metrics.lightingSlots || []),
        JSON.stringify(nextHistory),
        existing?.first_calibrated_at || now,
        now
      ]
    );
    return mergedStruct;
  } catch {
    return null;
  }
}

async function resolveLocationLabel(db, parcelId) {
  const cleanId = normalizeParcelId(parcelId);
  if (!cleanId || cleanId.startsWith('GEO:')) return cleanId;
  try {
    const row = await db.get(
      `SELECT pc.custom_name, lp.center_lat, lp.center_lng
       FROM land_parcels lp
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       WHERE lp.parcel_id = ?
       LIMIT 1`,
      [cleanId]
    );
    if (!row) return cleanId;
    const name = String(row.custom_name || '').trim();
    return name || cleanId;
  } catch {
    return cleanId;
  }
}

export async function buildAnonymousCalibrationActor(rawClientKey = '') {
  const digest = await computeCanonicalDigestHex({
    v: 1,
    guest: String(rawClientKey || 'mobile-guest').slice(0, 128)
  });
  return {
    id: `guest:${digest.slice(0, 16)}`,
    name: 'Guest Explorer',
    username: '',
    isGuest: true
  };
}

/**
 * Main Recursive Collaborative Calibration entrypoint:
 * Accepts ORB keyframes + architectural room geometry (corners, floor angle) + tracking telemetry
 * + optional private diagnostic calibration sample from any mobile user physically on-site.
 *
 * Recursively fuses stronger views, room corners, and floor planes into the shared location anchor
 * while tracking per-location improvement stats for the Admin Portal & Admin Menu.
 */
export async function contributeCollaborativeCalibration(
  db,
  {
    parcelId = '',
    user = null,
    body = {},
    userAgent = '',
    allowGuestPreMint = false,
    guestKey = '',
    storeSampleImageFn = null,
    deleteSampleImageFn = null,
    pinJsonFn = null
  } = {}
) {
  const cleanParcelId = normalizeParcelId(parcelId || body?.parcelId);
  const isParcelScoped = Boolean(
    cleanParcelId && cleanParcelId !== 'NEARBY' && !cleanParcelId.startsWith('GEO:')
  );

  let effectiveUser = user;
  let isGuestActor = false;
  if (!effectiveUser?.id) {
    if (!allowGuestPreMint || isParcelScoped) {
      throw new LandmarkServiceError('Google sign-in required.', 401);
    }
    effectiveUser = await buildAnonymousCalibrationActor(
      guestKey || body?.guestSessionId || userAgent
    );
    isGuestActor = true;
  }

  if (!looksMobileRequest(body?.deviceProfile, userAgent)) {
    throw new LandmarkServiceError(
      'Mobile device on site is required to contribute collaborative AR spatial calibration.',
      403
    );
  }
  const lat = Number(body?.lat);
  const lng = Number(body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new LandmarkServiceError('Live GPS coordinates (lat, lng) are required.', 400);
  }

  let geohash = String(body?.geohash || '').trim().toLowerCase();
  let parcelRow = null;
  let existingAnchor = null;

  if (isParcelScoped) {
    [parcelRow, existingAnchor] = await Promise.all([
      db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId]).catch(() => null),
      db
        .get('SELECT * FROM parcel_landmark_anchors WHERE parcel_id = ?', [cleanParcelId])
        .catch(() => null)
    ]);
    geohash =
      parcelRow?.geohash ||
      existingAnchor?.geohash ||
      geohash ||
      cleanParcelId.replace(/^GLAND-/, '').toLowerCase();
    if (geohash && geohash.length >= 4) {
      const bounds = decodeGeohashBounds(geohash);
      const distM = haversineMeters(lat, lng, bounds.center[0], bounds.center[1]);
      if (distM > LANDMARK_FETCH_MAX_DISTANCE_M) {
        throw new LandmarkServiceError(
          `Must be within ${LANDMARK_FETCH_MAX_DISTANCE_M}m of ${cleanParcelId} to contribute calibration (currently ${Math.round(distM)}m away).`,
          403
        );
      }
    }
  } else {
    geohash = geohash || encodeGeohash(lat, lng, 7);
  }

  const locationKey = isParcelScoped ? cleanParcelId : `GEO:${geohash.slice(0, 7).toUpperCase()}`;
  const solar = computeSolarPosition(lat, lng, new Date());

  // Validate ORB keyframes strictly WITHOUT allowing images inside the keyframe payload
  const rawKeyframes = Array.isArray(body?.keyframes) ? body.keyframes : [];
  let cleanKeyframes = [];
  if (rawKeyframes.length > 0) {
    const validated = validateLandmarkPackPayload(
      {
        keyframes: rawKeyframes,
        lightingTag: body?.lightingTag || ''
      },
      { fallbackSolarRegime: solar.regime }
    );
    cleanKeyframes = validated.cleanKeyframes;
  }

  const topLevelStructural = sanitizeStructuralGeometry(body?.structural);
  const incomingStructs = [
    ...cleanKeyframes.map((kf) => kf.structural).filter(Boolean),
    ...(topLevelStructural ? [topLevelStructural] : [])
  ];

  const metrics = body?.sessionMetrics && typeof body.sessionMetrics === 'object' ? body.sessionMetrics : {};
  const deviceInfo = sanitizeCalibrationDeviceProfile(body?.deviceProfile, metrics, userAgent);
  const trackingSource = String(metrics.trackingSource || body?.trackingSource || '').trim().slice(0, 40);
  const gpsAccuracyM = Number.isFinite(Number(metrics.gpsAccuracyM ?? body?.gpsAccuracyM))
    ? clampNum(metrics.gpsAccuracyM ?? body?.gpsAccuracyM, 0, 500, 0)
    : null;
  const inlierCount = Math.max(0, Math.round(Number(metrics.inlierCount ?? metrics.relocalizedInliers ?? 0)));
  const reprojErrPx = Number.isFinite(Number(metrics.reprojErrPx))
    ? clampNum(metrics.reprojErrPx, 0, 100, 0)
    : null;
  const lockMs = Number.isFinite(Number(metrics.lockDurationMs ?? metrics.lockMs))
    ? Math.max(0, Math.min(120000, Math.round(Number(metrics.lockDurationMs ?? metrics.lockMs))))
    : null;
  const magneticInterference = Boolean(metrics.magneticInterference);
  const webxrActive = Boolean(metrics.webxrActive);
  const floorOffsetMeters = Number.isFinite(Number(metrics.floorOffsetMeters))
    ? clampNum(metrics.floorOffsetMeters, -30, 30, 0)
    : null;

  const existingCalRow = await db
    .get('SELECT * FROM parcel_spatial_calibrations WHERE location_key = ?', [locationKey])
    .catch(() => null);
  const preMintSeedRow =
    isParcelScoped && !existingCalRow && geohash && geohash.length >= 7
      ? await db
          .get('SELECT * FROM parcel_spatial_calibrations WHERE location_key = ? LIMIT 1', [
            `GEO:${geohash.slice(0, 7).toUpperCase()}`
          ])
          .catch(() => null)
      : null;
  const existingProfile = existingCalRow
    ? formatStructuralProfileFromRow(existingCalRow)
    : preMintSeedRow
      ? formatStructuralProfileFromRow(preMintSeedRow)
      : null;

  let existingKeyframes = [];
  if (existingAnchor?.anchor_pack_json) {
    const parsedPack = parseJsonSafe(existingAnchor.anchor_pack_json, {});
    if (Array.isArray(parsedPack?.keyframes)) existingKeyframes = parsedPack.keyframes;
  }

  const qualityBeforeObj = computeCollaborativeLocationQuality(existingKeyframes, existingProfile);
  const qualityBefore = qualityBeforeObj.qualityScore;

  // Anti-poisoning gate for keyframe & structural promotion
  const qm = computePackQualityMetrics(cleanKeyframes);
  const maxCornerCount = incomingStructs.reduce((m, s) => Math.max(m, s.cornerCount || 0), 0);
  const maxFloorConf = incomingStructs.reduce((m, s) => Math.max(m, s.floorPlaneConfidence || 0), 0);
  const verifiedVisualMatch = inlierCount >= 5 && (reprojErrPx === null || reprojErrPx <= 12);
  const meetsOrbGate =
    qm.featureCount >= LANDMARK_INITIAL_CLAIM_MIN_FEATURES &&
    qm.spreadRatio >= LANDMARK_INITIAL_CLAIM_MIN_SPREAD &&
    qm.avgResponse >= LANDMARK_INITIAL_CLAIM_MIN_RESPONSE;
  const meetsStructuralGate = maxCornerCount >= 3 || maxFloorConf >= 0.2;

  let accepted = false;
  let rejectReason = '';
  let promotedKeyframes = 0;
  let nextKeyframes = existingKeyframes;
  let nextStructuralProfile = existingProfile;

  if (cleanKeyframes.length === 0 && incomingStructs.length === 0 && !webxrActive) {
    rejectReason = 'no_calibration_features_or_geometry';
  } else if (!meetsOrbGate && !verifiedVisualMatch && !meetsStructuralGate && !webxrActive) {
    rejectReason = 'below_anti_poisoning_quality_gate';
  } else {
    accepted = true;
    nextStructuralProfile = mergeStructuralProfiles(existingProfile, incomingStructs, {
      floorOffsetMeters,
      priorContributions: Number(existingCalRow?.accepted_contributions_count || 0)
    });

    if (cleanKeyframes.length > 0 && (meetsOrbGate || verifiedVisualMatch)) {
      const merged = mergeKeyframesRecursively(existingKeyframes, cleanKeyframes);
      nextKeyframes = merged.mergedKeyframes;
      promotedKeyframes = merged.promotedCount;
    }
  }

  const qualityAfterObj = computeCollaborativeLocationQuality(nextKeyframes, nextStructuralProfile);
  const qualityAfter = accepted ? qualityAfterObj.qualityScore : qualityBefore;
  const qualityGain = roundDec(qualityAfter - qualityBefore, 3);
  const now = new Date().toISOString();

  // Persist upgraded ORB landmark anchor pack + structuralProfile when keyframes were promoted
  let descriptorDigest = existingAnchor?.descriptor_digest || '';
  if (isParcelScoped && accepted && promotedKeyframes > 0 && nextKeyframes.length > 0) {
    const featureCount = nextKeyframes.reduce(
      (sum, kf) => sum + (Array.isArray(kf.features) ? kf.features.length : 0),
      0
    );
    const lightingSlots = qualityAfterObj.metrics.lightingSlots || ['daylight'];
    const packDoc = {
      version: 'graffiland-orb-anchor-v1',
      parcelId: cleanParcelId,
      geohash,
      sharedLandmarkOrigin: true,
      lightingSlots,
      keyframeCount: nextKeyframes.length,
      featureCount,
      structuralProfile: nextStructuralProfile,
      keyframes: nextKeyframes,
      updatedAt: now
    };
    descriptorDigest = await computeCanonicalDigestHex(nextKeyframes);
    packDoc.descriptorDigest = descriptorDigest;

    let ipfsPin = { cid: existingAnchor?.anchor_cid || '', uri: existingAnchor?.anchor_uri || '' };
    if (typeof pinJsonFn === 'function') {
      ipfsPin = await pinJsonFn(packDoc, `${cleanParcelId}-orb-landmarks.json`).catch(() => ipfsPin);
    }

    await db.run(
      `INSERT INTO parcel_landmark_anchors (
        parcel_id, geohash, anchor_cid, anchor_uri, descriptor_digest,
        keyframe_count, feature_count, anchor_pack_json,
        creator_sub, updated_by_sub, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(parcel_id) DO UPDATE SET
        anchor_cid = excluded.anchor_cid,
        anchor_uri = excluded.anchor_uri,
        descriptor_digest = excluded.descriptor_digest,
        keyframe_count = excluded.keyframe_count,
        feature_count = excluded.feature_count,
        anchor_pack_json = excluded.anchor_pack_json,
        updated_by_sub = excluded.updated_by_sub,
        updated_at = excluded.updated_at`,
      [
        cleanParcelId,
        geohash,
        ipfsPin.cid || '',
        ipfsPin.uri || '',
        descriptorDigest,
        nextKeyframes.length,
        featureCount,
        JSON.stringify(packDoc),
        existingAnchor?.creator_sub || user.id,
        user.id,
        existingAnchor?.created_at || now,
        now
      ]
    );

    // Refresh Auto ORB thresholds cleanly (never overriding owner custom override_flag = 1)
    const existingPolicy = await db
      .get('SELECT * FROM land_security_policies WHERE parcel_id = ?', [cleanParcelId])
      .catch(() => null);
    if (!existingPolicy) {
      await db.run(
        `INSERT INTO land_security_policies (
          parcel_id, owner_sub, require_passkey_unlock, require_orb_unlock,
          min_orb_inliers, max_reproj_err_px, origin_source, env_tier,
          auto_min_orb_inliers, auto_max_reproj_err_px, override_flag, lighting_adaptive, updated_at
        ) VALUES (?, ?, 0, 0, ?, ?, 'mobile_ar', 'unknown', ?, ?, 0, 1, ?)`,
        [
          cleanParcelId,
          parcelRow?.first_claimant_sub || user.id,
          qualityAfterObj.autoMinOrbInliers,
          qualityAfterObj.autoMaxReprojErrPx,
          qualityAfterObj.autoMinOrbInliers,
          qualityAfterObj.autoMaxReprojErrPx,
          now
        ]
      );
    } else {
      const isOverridden = Boolean(existingPolicy.override_flag);
      const nextMin = isOverridden
        ? Number(existingPolicy.min_orb_inliers)
        : qualityAfterObj.autoMinOrbInliers;
      const nextErr = isOverridden
        ? Number(existingPolicy.max_reproj_err_px)
        : qualityAfterObj.autoMaxReprojErrPx;
      await db.run(
        `UPDATE land_security_policies
         SET auto_min_orb_inliers = ?,
             auto_max_reproj_err_px = ?,
             min_orb_inliers = ?,
             max_reproj_err_px = ?,
             updated_at = ?
         WHERE parcel_id = ?`,
        [
          qualityAfterObj.autoMinOrbInliers,
          qualityAfterObj.autoMaxReprojErrPx,
          nextMin,
          nextErr,
          now,
          cleanParcelId
        ]
      );
    }
  }

  const actorLabel = isGuestActor
    ? 'Guest Explorer'
    : effectiveUser.username
      ? `@${effectiveUser.username}`
      : effectiveUser.name || String(effectiveUser.id).slice(0, 16);
  const contributionId = `cal_${crypto.randomUUID()}`;
  const dominantLighting =
    cleanKeyframes[0]?.lightingTag || normalizeLightingSlot(body?.lightingTag, solar.regime);
  const dominantHeadingFrame =
    cleanKeyframes.find((kf) => kf?.headingFrame)?.headingFrame || (webxrActive ? 'webxr-6dof' : '');
  const primaryStruct = incomingStructs[0] || null;

  await db.run(
    `INSERT INTO calibration_contributions (
      id, location_key, parcel_id, geohash, user_sub, actor_label,
      accepted, promoted_keyframes, reject_reason,
      quality_before, quality_after, quality_gain,
      tracking_source, lighting_slot, heading_frame,
      feature_count, corner_count, floor_angle_deg, floor_plane_confidence, indoor_likelihood,
      inlier_count, reproj_err_px, lock_ms, gps_accuracy_m,
      magnetic_interference, webxr_active,
      camera_pitch_deg, camera_roll_deg, camera_fov_deg,
      device_os, device_browser, device_model_hint, sensor_capabilities_json,
      created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      contributionId,
      locationKey,
      isParcelScoped ? cleanParcelId : '',
      geohash,
      String(effectiveUser.id),
      actorLabel,
      accepted ? 1 : 0,
      promotedKeyframes,
      rejectReason,
      qualityBefore,
      qualityAfter,
      qualityGain,
      trackingSource,
      dominantLighting,
      dominantHeadingFrame,
      qm.featureCount,
      maxCornerCount,
      primaryStruct?.floorAngleDeg ?? null,
      primaryStruct?.floorPlaneConfidence ?? 0,
      primaryStruct?.indoorLikelihood ?? 0,
      inlierCount,
      reprojErrPx,
      lockMs,
      gpsAccuracyM,
      magneticInterference ? 1 : 0,
      webxrActive ? 1 : 0,
      deviceInfo.cameraPitchDeg,
      deviceInfo.cameraRollDeg,
      deviceInfo.cameraFovDeg,
      deviceInfo.deviceOs,
      deviceInfo.deviceBrowser,
      deviceInfo.deviceModelHint,
      JSON.stringify(deviceInfo.sensorCapabilities || {}),
      now
    ]
  );

  // Optional private diagnostic calibration sample image capture (bounded <= 12 per location).
  // Unauthenticated guest sessions NEVER upload diagnostic camera images.
  let sampleSaved = false;
  let sampleId = '';
  const diag =
    !isGuestActor && body?.diagnosticSample && typeof body.diagnosticSample === 'object'
      ? body.diagnosticSample
      : null;
  if (diag?.imageDataUrl && typeof diag.imageDataUrl === 'string' && diag.imageDataUrl.startsWith('data:image/')) {
    const sampleKind = VALID_SAMPLE_KINDS.has(String(diag.sampleKind || '').toLowerCase())
      ? String(diag.sampleKind).toLowerCase()
      : magneticInterference
        ? 'interference_diagnostic'
        : accepted && promotedKeyframes > 0
          ? 'multi_angle_refinement'
          : 'calibration_lock';
    const candidateId = `calsmp_${crypto.randomUUID()}`;
    let stored = null;
    if (typeof storeSampleImageFn === 'function') {
      stored = await storeSampleImageFn({
        locationKey,
        sampleId: candidateId,
        dataUrl: diag.imageDataUrl
      }).catch(() => null);
    } else if (diag.imageDataUrl.length <= 140 * 1024) {
      // Local SQLite dev/test fallback when R2 bucket is not attached
      stored = {
        storedInR2: false,
        r2Key: '',
        mimeType: 'image/jpeg',
        byteLength: Math.round((diag.imageDataUrl.length * 3) / 4),
        dataUrl: diag.imageDataUrl
      };
    }

    if (stored) {
      const overlayStruct = sanitizeStructuralGeometry(diag.structural || primaryStruct);
      const orbPts = (cleanKeyframes[0]?.features || []).slice(0, 32).map((f) => ({
        u: f.u,
        v: f.v,
        response: f.response
      }));
      const samplePitchDeg = Number.isFinite(Number(diag.pitchDeg))
        ? roundDec(clampNum(diag.pitchDeg, -90, 90, 0), 1)
        : deviceInfo.cameraPitchDeg;
      const sampleRollDeg = Number.isFinite(Number(diag.rollDeg))
        ? roundDec(clampNum(diag.rollDeg, -180, 180, 0), 1)
        : deviceInfo.cameraRollDeg;
      const sampleFovDeg = Number.isFinite(Number(diag.cameraFovDeg))
        ? roundDec(clampNum(diag.cameraFovDeg, 25, 130, 60), 1)
        : deviceInfo.cameraFovDeg;
      const sampleDeviceSummary = String(diag.deviceSummary || deviceInfo.deviceSummary || '').slice(0, 140);
      const overlayJson = JSON.stringify({
        corners: overlayStruct?.corners || [],
        floorHorizonV: overlayStruct?.floorHorizonV ?? null,
        floorAngleDeg: overlayStruct?.floorAngleDeg ?? null,
        floorLineAngleDeg: overlayStruct?.floorLineAngleDeg ?? null,
        floorPlaneConfidence: overlayStruct?.floorPlaneConfidence ?? 0,
        verticalEdgeStrength: overlayStruct?.verticalEdgeStrength ?? 0,
        cameraRollResidualDeg: overlayStruct?.cameraRollResidualDeg ?? 0,
        cameraPitchDeg: samplePitchDeg,
        cameraRollDeg: sampleRollDeg,
        cameraFovDeg: sampleFovDeg,
        deviceSummary: sampleDeviceSummary,
        sceneKind: overlayStruct?.sceneKind || 'unknown',
        orbPoints: orbPts
      });
      await db.run(
        `INSERT INTO calibration_diagnostic_samples (
          id, location_key, parcel_id, geohash, contribution_id, user_sub, actor_label,
          sample_kind, r2_key, mime_type, byte_length, width, height, thumbnail_data_url,
          lighting_slot, mean_luminance, tracking_source, gps_accuracy_m,
          yaw_deg, pitch_deg, roll_deg, camera_fov_deg, device_summary,
          reproj_err_px, inlier_count, quality_score,
          structural_overlay_json, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [
          candidateId,
          locationKey,
          isParcelScoped ? cleanParcelId : '',
          geohash,
          contributionId,
          String(effectiveUser.id),
          actorLabel,
          sampleKind,
          stored.r2Key || '',
          stored.mimeType || 'image/jpeg',
          Number(stored.byteLength || 0),
          Math.max(0, Math.min(640, Math.round(Number(diag.width || 320)))),
          Math.max(0, Math.min(480, Math.round(Number(diag.height || 240)))),
          stored.storedInR2 ? '' : stored.dataUrl || '',
          dominantLighting,
          Number.isFinite(Number(diag.meanLuminance)) ? roundDec(diag.meanLuminance, 1) : null,
          trackingSource,
          gpsAccuracyM,
          Number.isFinite(Number(diag.yawDeg)) ? roundDec(diag.yawDeg, 1) : null,
          samplePitchDeg,
          sampleRollDeg,
          sampleFovDeg,
          sampleDeviceSummary,
          reprojErrPx,
          inlierCount,
          qualityAfter,
          overlayJson,
          now
        ]
      );
      sampleSaved = true;
      sampleId = candidateId;

      // Keep rolling cap of MAX_DIAGNOSTIC_SAMPLES_PER_LOCATION per location
      const oldSamples = await db
        .all(
          `SELECT id, r2_key FROM calibration_diagnostic_samples
           WHERE location_key = ?
           ORDER BY created_at DESC
           LIMIT 50 OFFSET ?`,
          [locationKey, MAX_DIAGNOSTIC_SAMPLES_PER_LOCATION]
        )
        .catch(() => []);
      for (const old of oldSamples || []) {
        if (old.r2_key && typeof deleteSampleImageFn === 'function') {
          await deleteSampleImageFn(old.r2_key).catch(() => {});
        }
        await db
          .run('DELETE FROM calibration_diagnostic_samples WHERE id = ?', [old.id])
          .catch(() => {});
      }
    }
  }

  // Recompute rolling averages & location summary row
  const sampleCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM calibration_diagnostic_samples WHERE location_key = ?', [
      locationKey
    ])
    .catch(() => ({ cnt: 0 }));
  const sampleImageCount = Number(sampleCountRow?.cnt || 0);

  const prevContribs = parseJsonSafe(existingCalRow?.contributors_json, []);
  const contribSet = new Set(Array.isArray(prevContribs) ? prevContribs : []);
  contribSet.add(String(effectiveUser.id));
  const nextContribs = Array.from(contribSet).slice(-500);

  const prevTotal = Number(existingCalRow?.total_contributions_count || 0);
  const nextTotal = prevTotal + 1;
  const nextAccepted = Number(existingCalRow?.accepted_contributions_count || 0) + (accepted ? 1 : 0);
  const nextRejected = Number(existingCalRow?.rejected_contributions_count || 0) + (accepted ? 0 : 1);
  const nextRecursive =
    Number(existingCalRow?.recursive_updates_count || 0) +
    (accepted && (promotedKeyframes > 0 || incomingStructs.length > 0) ? 1 : 0);

  const runningAvg = (prevAvg, prevN, nextVal) => {
    if (nextVal === null || nextVal === undefined || !Number.isFinite(Number(nextVal))) {
      return roundDec(Number(prevAvg || 0), 2);
    }
    if (prevN <= 0 || Number(prevAvg || 0) === 0) return roundDec(Number(nextVal), 2);
    const w = Math.min(25, prevN);
    return roundDec((Number(prevAvg) * w + Number(nextVal)) / (w + 1), 2);
  };

  const nextAvgInliers = runningAvg(existingCalRow?.avg_inliers, prevTotal, inlierCount > 0 ? inlierCount : null);
  const nextAvgReproj = runningAvg(existingCalRow?.avg_reproj_err_px, prevTotal, reprojErrPx);
  const nextAvgLockMs = runningAvg(existingCalRow?.avg_lock_ms, prevTotal, lockMs);
  const nextAvgGpsAcc = runningAvg(existingCalRow?.avg_gps_accuracy_m, prevTotal, gpsAccuracyM);
  const nextWebxrCount = Number(existingCalRow?.webxr_sessions_count || 0) + (webxrActive ? 1 : 0);
  const nextInterferenceCount =
    Number(existingCalRow?.interference_events_count || 0) + (magneticInterference ? 1 : 0);

  const initQ = existingCalRow
    ? Number(existingCalRow.initial_quality_score || qualityBefore || qualityAfter)
    : qualityAfter;
  const finalQ = accepted ? qualityAfter : Number(existingCalRow?.current_quality_score || qualityBefore);
  const deltaQ = roundDec(finalQ - initQ, 3);

  const prevHistory = parseJsonSafe(existingCalRow?.quality_history_json, []);
  const nextHistory = [
    ...(Array.isArray(prevHistory) ? prevHistory : []),
    {
      at: now,
      qualityScore: finalQ,
      contributors: nextContribs.length,
      corners: nextStructuralProfile?.cornerCount || 0,
      floorConfidence: nextStructuralProfile?.floorPlaneConfidence || 0,
      reprojErrPx,
      promotedKeyframes,
      accepted,
      actorLabel
    }
  ].slice(-MAX_QUALITY_HISTORY_ENTRIES);

  const prevDeviceProfiles = parseJsonSafe(existingCalRow?.device_profiles_json, {});
  const nextDeviceProfiles = mergeDeviceProfilesMap(prevDeviceProfiles, deviceInfo, {
    webxrActive,
    now
  });

  const locationLabel =
    String(body?.locationLabel || '').trim().slice(0, 120) ||
    existingCalRow?.location_label ||
    (await resolveLocationLabel(db, isParcelScoped ? cleanParcelId : locationKey));

  await db.run(
    `INSERT INTO parcel_spatial_calibrations (
      location_key, parcel_id, geohash, location_label, scene_kind, indoor_likelihood,
      initial_quality_score, current_quality_score, quality_delta,
      recursive_updates_count, total_contributions_count, accepted_contributions_count,
      rejected_contributions_count, unique_contributors_count, contributors_json,
      consensus_corners_json, corner_count, floor_angle_deg, floor_horizon_v,
      floor_plane_confidence, consensus_floor_offset_m, vertical_edge_strength,
      camera_roll_residual_deg, true_north_keyframes_count, lighting_slots_json,
      avg_inliers, avg_reproj_err_px, avg_lock_ms, avg_gps_accuracy_m,
      webxr_sessions_count, interference_events_count, sample_image_count,
      device_profiles_json,
      quality_history_json, first_calibrated_at, last_updated_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(location_key) DO UPDATE SET
      geohash = COALESCE(NULLIF(excluded.geohash, ''), parcel_spatial_calibrations.geohash),
      location_label = COALESCE(NULLIF(excluded.location_label, ''), parcel_spatial_calibrations.location_label),
      scene_kind = excluded.scene_kind,
      indoor_likelihood = excluded.indoor_likelihood,
      current_quality_score = excluded.current_quality_score,
      quality_delta = excluded.quality_delta,
      recursive_updates_count = excluded.recursive_updates_count,
      total_contributions_count = excluded.total_contributions_count,
      accepted_contributions_count = excluded.accepted_contributions_count,
      rejected_contributions_count = excluded.rejected_contributions_count,
      unique_contributors_count = excluded.unique_contributors_count,
      contributors_json = excluded.contributors_json,
      consensus_corners_json = excluded.consensus_corners_json,
      corner_count = excluded.corner_count,
      floor_angle_deg = excluded.floor_angle_deg,
      floor_horizon_v = excluded.floor_horizon_v,
      floor_plane_confidence = excluded.floor_plane_confidence,
      consensus_floor_offset_m = excluded.consensus_floor_offset_m,
      vertical_edge_strength = excluded.vertical_edge_strength,
      camera_roll_residual_deg = excluded.camera_roll_residual_deg,
      true_north_keyframes_count = excluded.true_north_keyframes_count,
      lighting_slots_json = excluded.lighting_slots_json,
      avg_inliers = excluded.avg_inliers,
      avg_reproj_err_px = excluded.avg_reproj_err_px,
      avg_lock_ms = excluded.avg_lock_ms,
      avg_gps_accuracy_m = excluded.avg_gps_accuracy_m,
      webxr_sessions_count = excluded.webxr_sessions_count,
      interference_events_count = excluded.interference_events_count,
      sample_image_count = excluded.sample_image_count,
      device_profiles_json = excluded.device_profiles_json,
      quality_history_json = excluded.quality_history_json,
      last_updated_at = excluded.last_updated_at`,
    [
      locationKey,
      isParcelScoped ? cleanParcelId : '',
      geohash,
      locationLabel,
      nextStructuralProfile?.sceneKind || existingCalRow?.scene_kind || 'unknown',
      Number(nextStructuralProfile?.indoorLikelihood ?? existingCalRow?.indoor_likelihood ?? 0),
      initQ,
      finalQ,
      deltaQ,
      nextRecursive,
      nextTotal,
      nextAccepted,
      nextRejected,
      nextContribs.length,
      JSON.stringify(nextContribs),
      JSON.stringify(nextStructuralProfile?.consensusCorners || []),
      Number(nextStructuralProfile?.cornerCount || 0),
      nextStructuralProfile?.floorAngleDeg ?? null,
      nextStructuralProfile?.floorHorizonV ?? null,
      Number(nextStructuralProfile?.floorPlaneConfidence || 0),
      Number(nextStructuralProfile?.consensusFloorOffsetM || 0),
      Number(nextStructuralProfile?.verticalEdgeStrength || 0),
      Number(nextStructuralProfile?.cameraRollResidualDeg || 0),
      Number(qualityAfterObj.trueNorthCount || 0),
      JSON.stringify(qualityAfterObj.metrics.lightingSlots || []),
      nextAvgInliers,
      nextAvgReproj,
      nextAvgLockMs,
      nextAvgGpsAcc,
      nextWebxrCount,
      nextInterferenceCount,
      sampleImageCount,
      JSON.stringify(nextDeviceProfiles),
      JSON.stringify(nextHistory),
      existingCalRow?.first_calibrated_at || now,
      now
    ]
  );

  return {
    ok: true,
    contributionId,
    locationKey,
    locationScope: isParcelScoped ? 'parcel' : 'pre_mint_geohash',
    parcelId: isParcelScoped ? cleanParcelId : '',
    accepted,
    rejectReason,
    promotedKeyframes,
    descriptorDigest,
    qualityBefore,
    qualityAfter: finalQ,
    qualityGain,
    qualityDeltaFromInitial: deltaQ,
    uniqueContributorsCount: nextContribs.length,
    recursiveUpdatesCount: nextRecursive,
    sampleSaved,
    sampleId,
    cameraPitchDeg: deviceInfo.cameraPitchDeg,
    cameraRollDeg: deviceInfo.cameraRollDeg,
    cameraFovDeg: deviceInfo.cameraFovDeg,
    deviceSummary: deviceInfo.deviceSummary,
    structuralProfile: nextStructuralProfile,
    lightingSlots: qualityAfterObj.metrics.lightingSlots || []
  };
}

/**
 * Records a post-lock AR tracking drift & relocalization report for a parcel or pre-mint
 * `GEO:<geohash7>` room so Admin Portal & Admin Menu can detect unstable locations and
 * device/sensor combinations experiencing yaw drift or tracking loss.
 */
export async function recordCalibrationDriftReport(
  db,
  { parcelId = '', user = null, body = {}, userAgent = '', allowGuestPreMint = false, guestKey = '' } = {}
) {
  const cleanParcelId = normalizeParcelId(parcelId || body?.parcelId);
  const isParcelScoped = Boolean(
    cleanParcelId && cleanParcelId !== 'NEARBY' && !cleanParcelId.startsWith('GEO:')
  );

  let effectiveUser = user;
  let isGuestActor = false;
  if (!effectiveUser?.id) {
    if (!allowGuestPreMint || isParcelScoped) {
      throw new LandmarkServiceError('Google sign-in required.', 401);
    }
    effectiveUser = await buildAnonymousCalibrationActor(
      guestKey || body?.guestSessionId || userAgent
    );
    isGuestActor = true;
  }

  if (!looksMobileRequest(body?.deviceProfile, userAgent)) {
    throw new LandmarkServiceError(
      'Mobile device on site is required to report AR tracking drift telemetry.',
      403
    );
  }
  const lat = Number(body?.lat);
  const lng = Number(body?.lng);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    throw new LandmarkServiceError('Live GPS coordinates (lat, lng) are required.', 400);
  }

  const elapsedSec = roundDec(clampNum(body?.elapsedSec ?? body?.sessionElapsedSec, 0, 3600, 0), 1);
  if (elapsedSec < 10) {
    throw new LandmarkServiceError('Drift telemetry window must be at least 10 seconds.', 400);
  }

  let geohash = String(body?.geohash || '').trim().toLowerCase();
  if (isParcelScoped) {
    const [parcelRow, existingAnchor] = await Promise.all([
      db.get('SELECT * FROM land_parcels WHERE parcel_id = ?', [cleanParcelId]).catch(() => null),
      db
        .get('SELECT * FROM parcel_landmark_anchors WHERE parcel_id = ?', [cleanParcelId])
        .catch(() => null)
    ]);
    geohash =
      parcelRow?.geohash ||
      existingAnchor?.geohash ||
      geohash ||
      cleanParcelId.replace(/^GLAND-/, '').toLowerCase();
    if (geohash && geohash.length >= 4) {
      const bounds = decodeGeohashBounds(geohash);
      const distM = haversineMeters(lat, lng, bounds.center[0], bounds.center[1]);
      if (distM > LANDMARK_FETCH_MAX_DISTANCE_M) {
        throw new LandmarkServiceError(
          `Must be within ${LANDMARK_FETCH_MAX_DISTANCE_M}m of ${cleanParcelId} to report tracking drift (currently ${Math.round(distM)}m away).`,
          403
        );
      }
    }
  } else {
    geohash = geohash || encodeGeohash(lat, lng, 7);
  }

  const locationKey = isParcelScoped ? cleanParcelId : `GEO:${geohash.slice(0, 7).toUpperCase()}`;
  const trackingSource = String(body?.trackingSource || '').trim().slice(0, 40);
  const yawDriftDegPerMin = roundDec(clampNum(body?.yawDriftDegPerMin, 0, 180, 0), 2);
  const maxYawStepDeg = roundDec(clampNum(body?.maxYawStepDeg, 0, 180, 0), 2);
  const orbCorrectionDeg = roundDec(clampNum(body?.orbCorrectionDeg, 0, 180, 0), 2);
  const avgReprojErrPx = Number.isFinite(Number(body?.avgReprojErrPx))
    ? roundDec(clampNum(body.avgReprojErrPx, 0, 100, 0), 2)
    : null;
  const relocalizationCount = Math.max(0, Math.min(500, Math.round(Number(body?.relocalizationCount || 0))));
  const trackingLossCount = Math.max(0, Math.min(500, Math.round(Number(body?.trackingLossCount || 0))));
  const interferenceEventsCount = Math.max(
    0,
    Math.min(500, Math.round(Number(body?.interferenceEventsCount || 0)))
  );
  const stableSec = roundDec(
    clampNum(
      body?.stableSec ?? (trackingLossCount === 0 ? elapsedSec : Math.max(0, elapsedSec * 0.5)),
      0,
      elapsedSec,
      0
    ),
    1
  );

  const deviceInfo = sanitizeCalibrationDeviceProfile(body?.deviceProfile, body, userAgent);
  const actorLabel = isGuestActor
    ? 'Guest Explorer'
    : effectiveUser.username
      ? `@${effectiveUser.username}`
      : effectiveUser.name || String(effectiveUser.id).slice(0, 16);
  const reportId = `caldrf_${crypto.randomUUID()}`;
  const now = new Date().toISOString();

  await db.run(
    `INSERT INTO calibration_drift_reports (
      id, location_key, parcel_id, geohash, user_sub, actor_label,
      tracking_source, webxr_active, elapsed_sec,
      yaw_drift_deg_per_min, max_yaw_step_deg, orb_correction_deg,
      relocalization_count, tracking_loss_count, interference_count,
      avg_reproj_err_px, camera_pitch_deg, camera_roll_deg,
      device_os, device_browser, device_summary, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      reportId,
      locationKey,
      isParcelScoped ? cleanParcelId : '',
      geohash,
      String(effectiveUser.id),
      actorLabel,
      trackingSource,
      deviceInfo.sensorCapabilities?.webxrActive ? 1 : 0,
      elapsedSec,
      yawDriftDegPerMin,
      maxYawStepDeg,
      orbCorrectionDeg,
      relocalizationCount,
      trackingLossCount,
      interferenceEventsCount,
      avgReprojErrPx,
      deviceInfo.cameraPitchDeg,
      deviceInfo.cameraRollDeg,
      deviceInfo.deviceOs,
      deviceInfo.deviceBrowser,
      deviceInfo.deviceSummary,
      now
    ]
  );

  // Retain latest MAX_DRIFT_REPORTS_PER_LOCATION per location
  const oldReports = await db
    .all(
      `SELECT id FROM calibration_drift_reports
       WHERE location_key = ?
       ORDER BY created_at DESC
       LIMIT 50 OFFSET ?`,
      [locationKey, MAX_DRIFT_REPORTS_PER_LOCATION]
    )
    .catch(() => []);
  for (const old of oldReports || []) {
    await db.run('DELETE FROM calibration_drift_reports WHERE id = ?', [old.id]).catch(() => {});
  }

  const existingCalRow = await db
    .get('SELECT * FROM parcel_spatial_calibrations WHERE location_key = ?', [locationKey])
    .catch(() => null);

  const prevDriftCount = Number(existingCalRow?.drift_reports_count || 0);
  const nextDriftCount = prevDriftCount + 1;
  const w = Math.min(25, prevDriftCount);
  const nextAvgDrift =
    prevDriftCount <= 0
      ? yawDriftDegPerMin
      : roundDec((Number(existingCalRow?.avg_yaw_drift_deg_per_min || 0) * w + yawDriftDegPerMin) / (w + 1), 2);
  const nextMaxDrift = roundDec(
    Math.max(Number(existingCalRow?.max_yaw_drift_deg_per_min || 0), yawDriftDegPerMin),
    2
  );
  const nextRelocs = Number(existingCalRow?.relocalizations_total || 0) + relocalizationCount;
  const nextLosses = Number(existingCalRow?.tracking_losses_total || 0) + trackingLossCount;
  const nextAvgStableSec =
    prevDriftCount <= 0
      ? stableSec
      : roundDec((Number(existingCalRow?.avg_session_stable_sec || 0) * w + stableSec) / (w + 1), 1);
  const nextInterference =
    Number(existingCalRow?.interference_events_count || 0) + (interferenceEventsCount > 0 ? 1 : 0);

  const prevDeviceProfiles = parseJsonSafe(existingCalRow?.device_profiles_json, {});
  const nextDeviceProfiles = mergeDeviceProfilesMap(prevDeviceProfiles, deviceInfo, {
    webxrActive: Boolean(deviceInfo.sensorCapabilities?.webxrActive),
    yawDriftDegPerMin,
    trackingLossCount,
    now
  });

  if (existingCalRow) {
    await db.run(
      `UPDATE parcel_spatial_calibrations
       SET avg_yaw_drift_deg_per_min = ?,
           max_yaw_drift_deg_per_min = ?,
           drift_reports_count = ?,
           relocalizations_total = ?,
           tracking_losses_total = ?,
           avg_session_stable_sec = ?,
           interference_events_count = ?,
           device_profiles_json = ?,
           last_updated_at = ?
       WHERE location_key = ?`,
      [
        nextAvgDrift,
        nextMaxDrift,
        nextDriftCount,
        nextRelocs,
        nextLosses,
        nextAvgStableSec,
        nextInterference,
        JSON.stringify(nextDeviceProfiles),
        now,
        locationKey
      ]
    );
  } else {
    const locationLabel =
      String(body?.locationLabel || '').trim().slice(0, 120) ||
      (await resolveLocationLabel(db, isParcelScoped ? cleanParcelId : locationKey));
    await db.run(
      `INSERT INTO parcel_spatial_calibrations (
        location_key, parcel_id, geohash, location_label, scene_kind, indoor_likelihood,
        avg_yaw_drift_deg_per_min, max_yaw_drift_deg_per_min, drift_reports_count,
        relocalizations_total, tracking_losses_total, avg_session_stable_sec,
        interference_events_count, device_profiles_json,
        first_calibrated_at, last_updated_at
      ) VALUES (?, ?, ?, ?, 'unknown', 0, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        locationKey,
        isParcelScoped ? cleanParcelId : '',
        geohash,
        locationLabel,
        nextAvgDrift,
        nextMaxDrift,
        nextDriftCount,
        nextRelocs,
        nextLosses,
        nextAvgStableSec,
        nextInterference,
        JSON.stringify(nextDeviceProfiles),
        now,
        now
      ]
    );
  }

  return {
    ok: true,
    reportId,
    locationKey,
    locationScope: isParcelScoped ? 'parcel' : 'pre_mint_geohash',
    parcelId: isParcelScoped ? cleanParcelId : '',
    yawDriftDegPerMin,
    maxYawStepDeg,
    orbCorrectionDeg,
    relocalizationCount,
    trackingLossCount,
    avgYawDriftDegPerMin: nextAvgDrift,
    maxYawDriftDegPerMin: nextMaxDrift,
    driftReportsCount: nextDriftCount
  };
}

/**
 * Fetches a location's crowd-fused spatial calibration profile and tells mobile clients
 * whether fresh diagnostic sample imagery would be helpful for that location.
 */
export async function getLocationSpatialCalibrationForFetch(db, parcelId) {
  const cleanId = normalizeParcelId(parcelId);
  if (!db || !cleanId) return { structuralProfile: null, needsDiagnosticSample: false, calibrationStats: null };
  try {
    const row = await db.get(
      'SELECT * FROM parcel_spatial_calibrations WHERE location_key = ? OR parcel_id = ? LIMIT 1',
      [cleanId, cleanId]
    );
    if (!row) {
      return {
        structuralProfile: null,
        needsDiagnosticSample: true,
        calibrationStats: {
          uniqueContributorsCount: 0,
          recursiveUpdatesCount: 0,
          currentQualityScore: 0,
          sampleImageCount: 0
        }
      };
    }
    const latestSample = await db
      .get(
        'SELECT created_at FROM calibration_diagnostic_samples WHERE location_key = ? ORDER BY created_at DESC LIMIT 1',
        [row.location_key]
      )
      .catch(() => null);
    const lastSampleAgeMs = latestSample?.created_at
      ? Date.now() - Date.parse(latestSample.created_at)
      : Infinity;
    const needsDiagnosticSample =
      Number(row.sample_image_count || 0) < 6 ||
      lastSampleAgeMs > 12 * 60 * 60 * 1000 ||
      Number(row.current_quality_score || 0) < 0.72;
    const profile = formatStructuralProfileFromRow(row);
    return {
      structuralProfile: profile,
      needsDiagnosticSample,
      calibrationStats: {
        uniqueContributorsCount: Number(row.unique_contributors_count || 0),
        recursiveUpdatesCount: Number(row.recursive_updates_count || 0),
        currentQualityScore: Number(row.current_quality_score || 0),
        qualityDelta: Number(row.quality_delta || 0),
        cornerCount: Number(row.corner_count || 0),
        floorAngleDeg: profile?.floorAngleDeg ?? null,
        floorPlaneConfidence: Number(row.floor_plane_confidence || 0),
        sampleImageCount: Number(row.sample_image_count || 0)
      }
    };
  } catch {
    return { structuralProfile: null, needsDiagnosticSample: false, calibrationStats: null };
  }
}

function formatAdminLocationRow(r) {
  const lightingSlots = parseJsonSafe(r.lighting_slots_json, []);
  const qualityHistory = parseJsonSafe(r.quality_history_json, []);
  const deviceProfiles = parseJsonSafe(r.device_profiles_json, {});
  const totalContrib = Number(r.total_contributions_count || 0);
  const webxrCount = Number(r.webxr_sessions_count || 0);
  const interferenceCount = Number(r.interference_events_count || 0);
  const customName = String(r.custom_name || '').trim();
  const hasCoords = Number.isFinite(Number(r.center_lat)) && Number.isFinite(Number(r.center_lng));
  const areaLabel = hasCoords
    ? `${Number(r.center_lat).toFixed(4)}, ${Number(r.center_lng).toFixed(4)}`
    : r.geohash
      ? `#${String(r.geohash).slice(0, 7)}`
      : '';
  const isPreMint = !r.parcel_id || String(r.location_key || '').startsWith('GEO:');
  const displayName =
    customName ||
    String(r.location_label || '').trim() ||
    r.parcel_id ||
    r.location_key;

  return {
    locationKey: r.location_key,
    locationScope: isPreMint ? 'pre_mint_geohash' : 'parcel',
    parcelId: r.parcel_id || '',
    geohash: r.geohash || '',
    displayName,
    areaLabel,
    sceneKind: r.scene_kind || 'unknown',
    indoorLikelihood: Number(r.indoor_likelihood || 0),
    initialQualityScore: Number(r.initial_quality_score || 0),
    currentQualityScore: Number(r.current_quality_score || 0),
    qualityDelta: Number(r.quality_delta || 0),
    recursiveUpdatesCount: Number(r.recursive_updates_count || 0),
    totalContributionsCount: totalContrib,
    acceptedContributionsCount: Number(r.accepted_contributions_count || 0),
    rejectedContributionsCount: Number(r.rejected_contributions_count || 0),
    uniqueContributorsCount: Number(r.unique_contributors_count || 0),
    cornerCount: Number(r.corner_count || 0),
    floorAngleDeg:
      r.floor_angle_deg === null || r.floor_angle_deg === undefined
        ? null
        : Number(r.floor_angle_deg),
    floorHorizonV:
      r.floor_horizon_v === null || r.floor_horizon_v === undefined
        ? null
        : Number(r.floor_horizon_v),
    floorPlaneConfidence: Number(r.floor_plane_confidence || 0),
    consensusFloorOffsetM: Number(r.consensus_floor_offset_m || 0),
    verticalEdgeStrength: Number(r.vertical_edge_strength || 0),
    cameraRollResidualDeg: Number(r.camera_roll_residual_deg || 0),
    trueNorthKeyframesCount: Number(r.true_north_keyframes_count || 0),
    lightingSlots: Array.isArray(lightingSlots) ? lightingSlots : [],
    avgInliers: Number(r.avg_inliers || 0),
    avgReprojErrPx: Number(r.avg_reproj_err_px || 0),
    avgLockMs: Number(r.avg_lock_ms || 0),
    avgGpsAccuracyM: Number(r.avg_gps_accuracy_m || 0),
    webxrSessionsCount: webxrCount,
    webxrPct: totalContrib > 0 ? Math.round((webxrCount / totalContrib) * 100) : 0,
    interferenceEventsCount: interferenceCount,
    interferencePct: totalContrib > 0 ? Math.round((interferenceCount / totalContrib) * 100) : 0,
    avgYawDriftDegPerMin: Number(r.avg_yaw_drift_deg_per_min || 0),
    maxYawDriftDegPerMin: Number(r.max_yaw_drift_deg_per_min || 0),
    driftReportsCount: Number(r.drift_reports_count || 0),
    relocalizationsTotal: Number(r.relocalizations_total || 0),
    trackingLossesTotal: Number(r.tracking_losses_total || 0),
    avgSessionStableSec: Number(r.avg_session_stable_sec || 0),
    deviceProfiles: deviceProfiles && typeof deviceProfiles === 'object' ? deviceProfiles : {},
    sampleImageCount: Number(r.sample_image_count || 0),
    historyPointsCount: Array.isArray(qualityHistory) ? qualityHistory.length : 0,
    firstCalibratedAt: r.first_calibrated_at || '',
    lastUpdatedAt: r.last_updated_at || ''
  };
}

/**
 * Aggregate calibration KPIs + top locations summary for Admin Overview and In-App Admin Menu.
 */
export async function getAdminCalibrationOverview(db, { topLimit = 8 } = {}) {
  try {
    const [agg, uniqueUsersRow, topRows] = await Promise.all([
      db.get(
        `SELECT
           COUNT(*) AS calibrated_locations,
           COALESCE(SUM(total_contributions_count), 0) AS total_contributions,
           COALESCE(SUM(accepted_contributions_count), 0) AS accepted_contributions,
           COALESCE(SUM(rejected_contributions_count), 0) AS rejected_contributions,
           COALESCE(SUM(recursive_updates_count), 0) AS recursive_updates,
           COALESCE(SUM(sample_image_count), 0) AS sample_images,
           COALESCE(SUM(webxr_sessions_count), 0) AS webxr_sessions,
           COALESCE(SUM(interference_events_count), 0) AS interference_events,
           COALESCE(AVG(current_quality_score), 0) AS avg_quality_score,
           COALESCE(AVG(quality_delta), 0) AS avg_quality_delta,
           COALESCE(AVG(CASE WHEN avg_reproj_err_px > 0 THEN avg_reproj_err_px END), 0) AS avg_reproj_err_px,
           COALESCE(AVG(corner_count), 0) AS avg_corners,
           SUM(CASE WHEN scene_kind IN ('indoor_room', 'semi_indoor') THEN 1 ELSE 0 END) AS indoor_locations,
           SUM(CASE WHEN quality_delta > 0.01 THEN 1 ELSE 0 END) AS improved_locations,
           SUM(CASE WHEN parcel_id = '' OR location_key LIKE 'GEO:%' THEN 1 ELSE 0 END) AS pre_mint_locations,
           COALESCE(AVG(CASE WHEN drift_reports_count > 0 THEN avg_yaw_drift_deg_per_min END), 0) AS avg_yaw_drift_deg_per_min,
           COALESCE(SUM(drift_reports_count), 0) AS total_drift_reports,
           COALESCE(SUM(relocalizations_total), 0) AS total_relocalizations,
           COALESCE(SUM(tracking_losses_total), 0) AS total_tracking_losses,
           SUM(CASE WHEN (avg_yaw_drift_deg_per_min >= 4.0 OR tracking_losses_total >= 2) THEN 1 ELSE 0 END) AS high_drift_locations
         FROM parcel_spatial_calibrations`,
        []
      ),
      db
        .get("SELECT COUNT(DISTINCT user_sub) AS cnt FROM calibration_contributions WHERE user_sub != ''", [])
        .catch(() => ({ cnt: 0 })),
      db
        .all(
          `SELECT psc.*, pc.custom_name, lp.center_lat, lp.center_lng
           FROM parcel_spatial_calibrations psc
           LEFT JOIN parcel_curations pc ON pc.parcel_id = psc.parcel_id
           LEFT JOIN land_parcels lp ON lp.parcel_id = psc.parcel_id
           ORDER BY psc.last_updated_at DESC
           LIMIT ?`,
          [Math.max(1, Math.min(25, Number(topLimit) || 8))]
        )
        .catch(() => [])
    ]);

    const totalContribs = Number(agg?.total_contributions || 0);
    const webxrSessions = Number(agg?.webxr_sessions || 0);

    return {
      summary: {
        calibratedLocations: Number(agg?.calibrated_locations || 0),
        improvedLocations: Number(agg?.improved_locations || 0),
        indoorLocations: Number(agg?.indoor_locations || 0),
        preMintLocations: Number(agg?.pre_mint_locations || 0),
        highDriftLocations: Number(agg?.high_drift_locations || 0),
        uniqueContributors: Number(uniqueUsersRow?.cnt || 0),
        totalContributions: totalContribs,
        acceptedContributions: Number(agg?.accepted_contributions || 0),
        rejectedContributions: Number(agg?.rejected_contributions || 0),
        recursiveUpdates: Number(agg?.recursive_updates || 0),
        sampleImages: Number(agg?.sample_images || 0),
        avgQualityScore: roundDec(Number(agg?.avg_quality_score || 0), 3),
        avgQualityDelta: roundDec(Number(agg?.avg_quality_delta || 0), 3),
        avgReprojErrPx: roundDec(Number(agg?.avg_reproj_err_px || 0), 2),
        avgCornersPerLocation: roundDec(Number(agg?.avg_corners || 0), 1),
        avgYawDriftDegPerMin: roundDec(Number(agg?.avg_yaw_drift_deg_per_min || 0), 2),
        totalDriftReports: Number(agg?.total_drift_reports || 0),
        totalRelocalizations: Number(agg?.total_relocalizations || 0),
        totalTrackingLosses: Number(agg?.total_tracking_losses || 0),
        webxrSessions,
        webxrPct: totalContribs > 0 ? Math.round((webxrSessions / totalContribs) * 100) : 0,
        interferenceEvents: Number(agg?.interference_events || 0)
      },
      topLocations: (topRows || []).map(formatAdminLocationRow)
    };
  } catch {
    return {
      summary: {
        calibratedLocations: 0,
        improvedLocations: 0,
        indoorLocations: 0,
        preMintLocations: 0,
        highDriftLocations: 0,
        uniqueContributors: 0,
        totalContributions: 0,
        acceptedContributions: 0,
        rejectedContributions: 0,
        recursiveUpdates: 0,
        sampleImages: 0,
        avgQualityScore: 0,
        avgQualityDelta: 0,
        avgReprojErrPx: 0,
        avgCornersPerLocation: 0,
        avgYawDriftDegPerMin: 0,
        totalDriftReports: 0,
        totalRelocalizations: 0,
        totalTrackingLosses: 0,
        webxrSessions: 0,
        webxrPct: 0,
        interferenceEvents: 0
      },
      topLocations: []
    };
  }
}

/**
 * Searchable, filterable, sortable list of per-location calibration intelligence for Admin Portal.
 */
export async function listAdminCalibrationLocations(
  db,
  { query = '', filter = 'all', sort = 'recent', limit = 60, offset = 0 } = {}
) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 60));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const q = String(query || '').trim().toLowerCase();

  const where = [];
  const params = [];

  if (q) {
    const like = `%${q}%`;
    where.push(
      `(LOWER(psc.location_key) LIKE ? OR LOWER(psc.parcel_id) LIKE ? OR LOWER(psc.location_label) LIKE ? OR LOWER(psc.geohash) LIKE ? OR LOWER(COALESCE(pc.custom_name, '')) LIKE ?)`
    );
    params.push(like, like, like, like, like);
  }
  if (filter === 'improved') {
    where.push('psc.quality_delta > 0.01');
  } else if (filter === 'indoor') {
    where.push("psc.scene_kind IN ('indoor_room', 'semi_indoor')");
  } else if (filter === 'has_samples') {
    where.push('psc.sample_image_count > 0');
  } else if (filter === 'pre_mint') {
    where.push("(psc.parcel_id = '' OR psc.location_key LIKE 'GEO:%')");
  } else if (filter === 'high_drift') {
    where.push('(psc.avg_yaw_drift_deg_per_min >= 4.0 OR psc.max_yaw_drift_deg_per_min >= 8.0 OR psc.tracking_losses_total >= 2)');
  } else if (filter === 'needs_attention') {
    where.push(
      '(psc.current_quality_score < 0.55 OR psc.avg_reproj_err_px > 8.5 OR psc.interference_events_count > 0 OR psc.avg_yaw_drift_deg_per_min >= 4.0 OR psc.tracking_losses_total >= 2)'
    );
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const orderSql =
    sort === 'contributors'
      ? 'psc.unique_contributors_count DESC, psc.recursive_updates_count DESC'
      : sort === 'quality_gain'
        ? 'psc.quality_delta DESC, psc.current_quality_score DESC'
        : sort === 'highest_drift'
          ? 'psc.avg_yaw_drift_deg_per_min DESC, psc.tracking_losses_total DESC, psc.relocalizations_total DESC'
          : sort === 'needs_help'
            ? 'psc.current_quality_score ASC, psc.avg_yaw_drift_deg_per_min DESC, psc.interference_events_count DESC'
            : 'psc.last_updated_at DESC';

  const [overview, countRow, rows] = await Promise.all([
    getAdminCalibrationOverview(db, { topLimit: 5 }),
    db
      .get(
        `SELECT COUNT(*) AS cnt
         FROM parcel_spatial_calibrations psc
         LEFT JOIN parcel_curations pc ON pc.parcel_id = psc.parcel_id
         LEFT JOIN land_parcels lp ON lp.parcel_id = psc.parcel_id
         ${whereSql}`,
        params
      )
      .catch(() => ({ cnt: 0 })),
    db
      .all(
        `SELECT psc.*, pc.custom_name, lp.center_lat, lp.center_lng
         FROM parcel_spatial_calibrations psc
         LEFT JOIN parcel_curations pc ON pc.parcel_id = psc.parcel_id
         LEFT JOIN land_parcels lp ON lp.parcel_id = psc.parcel_id
         ${whereSql}
         ORDER BY ${orderSql}
         LIMIT ? OFFSET ?`,
        [...params, safeLimit, safeOffset]
      )
      .catch(() => [])
  ]);

  return {
    total: Number(countRow?.cnt || 0),
    limit: safeLimit,
    offset: safeOffset,
    summary: overview.summary,
    locations: (rows || []).map(formatAdminLocationRow)
  };
}

/**
 * Full per-location calibration deep dive: room geometry consensus (corners + floor angle),
 * recursive quality progression timeline, contributor history, post-lock drift reports,
 * device/sensor profiles, and private diagnostic samples with detected corner/floor-line overlays.
 */
export async function getAdminCalibrationLocationDetail(db, locationKeyOrParcelId) {
  const cleanKey = normalizeParcelId(locationKeyOrParcelId);
  if (!cleanKey) return null;

  const row = await db
    .get(
      `SELECT psc.*, pc.custom_name, lp.center_lat, lp.center_lng
       FROM parcel_spatial_calibrations psc
       LEFT JOIN parcel_curations pc ON pc.parcel_id = psc.parcel_id
       LEFT JOIN land_parcels lp ON lp.parcel_id = psc.parcel_id
       WHERE psc.location_key = ? OR psc.parcel_id = ?
       LIMIT 1`,
      [cleanKey, cleanKey]
    )
    .catch(() => null);
  if (!row) return null;

  const [contributions, samples, driftReports, anchorRow] = await Promise.all([
    db
      .all(
        `SELECT * FROM calibration_contributions
         WHERE location_key = ?
         ORDER BY created_at DESC
         LIMIT 50`,
        [row.location_key]
      )
      .catch(() => []),
    db
      .all(
        `SELECT id, location_key, parcel_id, geohash, contribution_id, user_sub, actor_label,
                sample_kind, r2_key, mime_type, byte_length, width, height,
                (CASE WHEN thumbnail_data_url != '' THEN 1 ELSE 0 END) AS has_inline_thumb,
                lighting_slot, mean_luminance, tracking_source, gps_accuracy_m,
                yaw_deg, pitch_deg, roll_deg, camera_fov_deg, device_summary,
                reproj_err_px, inlier_count, quality_score,
                structural_overlay_json, created_at
         FROM calibration_diagnostic_samples
         WHERE location_key = ?
         ORDER BY created_at DESC
         LIMIT 20`,
        [row.location_key]
      )
      .catch(() => []),
    db
      .all(
        `SELECT * FROM calibration_drift_reports
         WHERE location_key = ?
         ORDER BY created_at DESC
         LIMIT 30`,
        [row.location_key]
      )
      .catch(() => []),
    row.parcel_id
      ? db
          .get(
            'SELECT descriptor_digest, keyframe_count, feature_count, updated_at FROM parcel_landmark_anchors WHERE parcel_id = ?',
            [row.parcel_id]
          )
          .catch(() => null)
      : Promise.resolve(null)
  ]);

  const formatted = formatAdminLocationRow(row);
  const consensusCorners = parseJsonSafe(row.consensus_corners_json, []);
  const qualityHistory = parseJsonSafe(row.quality_history_json, []);

  return {
    location: {
      ...formatted,
      consensusCorners: Array.isArray(consensusCorners) ? consensusCorners : [],
      qualityHistory: Array.isArray(qualityHistory) ? qualityHistory : [],
      anchorPack: anchorRow
        ? {
            descriptorDigest: anchorRow.descriptor_digest || '',
            keyframeCount: Number(anchorRow.keyframe_count || 0),
            featureCount: Number(anchorRow.feature_count || 0),
            updatedAt: anchorRow.updated_at || ''
          }
        : null
    },
    contributions: (contributions || []).map((c) => ({
      id: c.id,
      userSub: c.user_sub || '',
      actorLabel: c.actor_label || 'Visitor',
      accepted: Number(c.accepted || 0) === 1,
      promotedKeyframes: Number(c.promoted_keyframes || 0),
      rejectReason: c.reject_reason || '',
      qualityBefore: Number(c.quality_before || 0),
      qualityAfter: Number(c.quality_after || 0),
      qualityGain: Number(c.quality_gain || 0),
      trackingSource: c.tracking_source || '',
      lightingSlot: c.lighting_slot || 'daylight',
      headingFrame: c.heading_frame || '',
      featureCount: Number(c.feature_count || 0),
      cornerCount: Number(c.corner_count || 0),
      floorAngleDeg: c.floor_angle_deg === null ? null : Number(c.floor_angle_deg),
      floorPlaneConfidence: Number(c.floor_plane_confidence || 0),
      indoorLikelihood: Number(c.indoor_likelihood || 0),
      inlierCount: Number(c.inlier_count || 0),
      reprojErrPx: c.reproj_err_px === null ? null : Number(c.reproj_err_px),
      lockMs: c.lock_ms === null ? null : Number(c.lock_ms),
      gpsAccuracyM: c.gps_accuracy_m === null ? null : Number(c.gps_accuracy_m),
      magneticInterference: Number(c.magnetic_interference || 0) === 1,
      webxrActive: Number(c.webxr_active || 0) === 1,
      cameraPitchDeg:
        c.camera_pitch_deg === null || c.camera_pitch_deg === undefined
          ? null
          : Number(c.camera_pitch_deg),
      cameraRollDeg:
        c.camera_roll_deg === null || c.camera_roll_deg === undefined
          ? null
          : Number(c.camera_roll_deg),
      cameraFovDeg:
        c.camera_fov_deg === null || c.camera_fov_deg === undefined
          ? null
          : Number(c.camera_fov_deg),
      deviceOs: c.device_os || '',
      deviceBrowser: c.device_browser || '',
      deviceModelHint: c.device_model_hint || '',
      sensorCapabilities: parseJsonSafe(c.sensor_capabilities_json, {}),
      createdAt: c.created_at || ''
    })),
    driftReports: (driftReports || []).map((d) => ({
      id: d.id,
      userSub: d.user_sub || '',
      actorLabel: d.actor_label || 'Visitor',
      trackingSource: d.tracking_source || '',
      webxrActive: Number(d.webxr_active || 0) === 1,
      sessionElapsedSec: Number(d.elapsed_sec || 0),
      yawDriftDegPerMin: Number(d.yaw_drift_deg_per_min || 0),
      maxYawStepDeg: Number(d.max_yaw_step_deg || 0),
      orbCorrectionDeg: Number(d.orb_correction_deg || 0),
      avgReprojErrPx: d.avg_reproj_err_px === null ? null : Number(d.avg_reproj_err_px),
      relocalizationCount: Number(d.relocalization_count || 0),
      trackingLossCount: Number(d.tracking_loss_count || 0),
      interferenceEventsCount: Number(d.interference_count || 0),
      cameraPitchDeg:
        d.camera_pitch_deg === null || d.camera_pitch_deg === undefined
          ? null
          : Number(d.camera_pitch_deg),
      cameraRollDeg:
        d.camera_roll_deg === null || d.camera_roll_deg === undefined
          ? null
          : Number(d.camera_roll_deg),
      deviceOs: d.device_os || '',
      deviceBrowser: d.device_browser || '',
      deviceSummary: d.device_summary || '',
      createdAt: d.created_at || ''
    })),
    samples: (samples || []).map((s) => ({
      id: s.id,
      locationKey: s.location_key,
      parcelId: s.parcel_id || '',
      contributionId: s.contribution_id || '',
      actorLabel: s.actor_label || 'Visitor',
      sampleKind: s.sample_kind || 'calibration_lock',
      mimeType: s.mime_type || 'image/jpeg',
      byteLength: Number(s.byte_length || 0),
      width: Number(s.width || 0),
      height: Number(s.height || 0),
      hasImage: Boolean(s.r2_key || Number(s.has_inline_thumb || 0) === 1),
      imageEndpoint: `/api/admin/v2/calibration/samples/${encodeURIComponent(s.id)}/image`,
      lightingSlot: s.lighting_slot || 'daylight',
      meanLuminance: s.mean_luminance === null ? null : Number(s.mean_luminance),
      trackingSource: s.tracking_source || '',
      gpsAccuracyM: s.gps_accuracy_m === null ? null : Number(s.gps_accuracy_m),
      yawDeg: s.yaw_deg === null ? null : Number(s.yaw_deg),
      pitchDeg: s.pitch_deg === null ? null : Number(s.pitch_deg),
      rollDeg: s.roll_deg === null || s.roll_deg === undefined ? null : Number(s.roll_deg),
      cameraFovDeg:
        s.camera_fov_deg === null || s.camera_fov_deg === undefined
          ? null
          : Number(s.camera_fov_deg),
      deviceSummary: s.device_summary || '',
      reprojErrPx: s.reproj_err_px === null ? null : Number(s.reproj_err_px),
      inlierCount: Number(s.inlier_count || 0),
      qualityScore: Number(s.quality_score || 0),
      structuralOverlay: parseJsonSafe(s.structural_overlay_json, {}),
      createdAt: s.created_at || ''
    }))
  };
}

export async function getAdminCalibrationSampleRecord(db, sampleId) {
  const id = String(sampleId || '').trim();
  if (!id) return null;
  return db
    .get('SELECT * FROM calibration_diagnostic_samples WHERE id = ? LIMIT 1', [id])
    .catch(() => null);
}

export async function deleteAdminCalibrationSample(db, sampleId, { deleteSampleImageFn = null } = {}) {
  const row = await getAdminCalibrationSampleRecord(db, sampleId);
  if (!row) return { ok: false, deleted: false, error: 'Diagnostic sample not found.' };
  if (row.r2_key && typeof deleteSampleImageFn === 'function') {
    await deleteSampleImageFn(row.r2_key).catch(() => {});
  }
  await db.run('DELETE FROM calibration_diagnostic_samples WHERE id = ?', [row.id]);
  const rem = await db
    .get('SELECT COUNT(*) AS cnt FROM calibration_diagnostic_samples WHERE location_key = ?', [
      row.location_key
    ])
    .catch(() => ({ cnt: 0 }));
  await db
    .run('UPDATE parcel_spatial_calibrations SET sample_image_count = ? WHERE location_key = ?', [
      Number(rem?.cnt || 0),
      row.location_key
    ])
    .catch(() => {});
  return { ok: true, deleted: true, id: row.id, locationKey: row.location_key };
}

/**
 * Resets a location's entire calibration baseline (consensus room corners, floor angle,
 * drift rollups, contributor history, private diagnostic sample images, and optionally
 * its parcel ORB anchor pack) so rearranged/high-drift spaces rebuild cleanly from the
 * next crowd visits. Never touches land ownership or placed 3D artworks.
 */
export async function resetAdminCalibrationLocation(
  db,
  locationKeyOrParcelId,
  { deleteSampleImageFn = null, clearParcelAnchorPack = true } = {}
) {
  const cleanKey = normalizeParcelId(locationKeyOrParcelId);
  if (!cleanKey) {
    return { ok: false, reset: false, error: 'Location key is required.' };
  }
  const row = await db
    .get(
      'SELECT location_key, parcel_id FROM parcel_spatial_calibrations WHERE location_key = ? OR parcel_id = ? LIMIT 1',
      [cleanKey, cleanKey]
    )
    .catch(() => null);
  if (!row) {
    return { ok: false, reset: false, error: 'Calibration location not found.' };
  }

  const samples = await db
    .all('SELECT id, r2_key FROM calibration_diagnostic_samples WHERE location_key = ?', [
      row.location_key
    ])
    .catch(() => []);
  for (const s of samples || []) {
    if (s.r2_key && typeof deleteSampleImageFn === 'function') {
      await deleteSampleImageFn(s.r2_key).catch(() => {});
    }
  }

  const [contribCountRow, driftCountRow] = await Promise.all([
    db
      .get('SELECT COUNT(*) AS cnt FROM calibration_contributions WHERE location_key = ?', [
        row.location_key
      ])
      .catch(() => ({ cnt: 0 })),
    db
      .get('SELECT COUNT(*) AS cnt FROM calibration_drift_reports WHERE location_key = ?', [
        row.location_key
      ])
      .catch(() => ({ cnt: 0 }))
  ]);

  await db
    .run('DELETE FROM calibration_diagnostic_samples WHERE location_key = ?', [row.location_key])
    .catch(() => {});
  await db
    .run('DELETE FROM calibration_drift_reports WHERE location_key = ?', [row.location_key])
    .catch(() => {});
  await db
    .run('DELETE FROM calibration_contributions WHERE location_key = ?', [row.location_key])
    .catch(() => {});
  await db
    .run('DELETE FROM parcel_spatial_calibrations WHERE location_key = ?', [row.location_key])
    .catch(() => {});

  let clearedAnchorPack = false;
  if (clearParcelAnchorPack && row.parcel_id) {
    const existingAnchor = await db
      .get('SELECT parcel_id FROM parcel_landmark_anchors WHERE parcel_id = ? LIMIT 1', [
        row.parcel_id
      ])
      .catch(() => null);
    if (existingAnchor) {
      await db
        .run('DELETE FROM parcel_landmark_anchors WHERE parcel_id = ?', [row.parcel_id])
        .catch(() => {});
      clearedAnchorPack = true;
    }
  }

  return {
    ok: true,
    reset: true,
    locationKey: row.location_key,
    parcelId: row.parcel_id || '',
    clearedSamples: (samples || []).length,
    clearedContributions: Number(contribCountRow?.cnt || 0),
    clearedDriftReports: Number(driftCountRow?.cnt || 0),
    clearedAnchorPack
  };
}
