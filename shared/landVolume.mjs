import { decodeGeohashBounds, encodeGeohash } from '../server/services/pol.mjs';
import { LAND_VOLUME_LIMITS, VOXEL_STEP } from './constants.mjs';
import { sanitizeAndValidateText } from './textGuard.mjs';

const METERS_PER_DEG_LAT = 111320;

export function normalizeRotationDeg(deg = 0) {
  const n = Number(deg);
  if (!Number.isFinite(n)) return LAND_VOLUME_LIMITS.defaultRotationDeg;
  const wrapped = ((n % 360) + 360) % 360;
  return Number(wrapped.toFixed(2));
}

function metersPerDegLngAtLat(lat) {
  const cosLat = Math.max(0.08, Math.cos((Number(lat) * Math.PI) / 180));
  return METERS_PER_DEG_LAT * cosLat;
}

/**
 * Normalizes a persisted sculpture yaw (degrees from UI/API or radians from legacy records)
 * into radians — matching `yawToRadians` in `sculpturePlacement.mjs`.
 */
function normalizeVolumeYawToRadians(yaw) {
  const val = Number(yaw || 0);
  if (!Number.isFinite(val) || val === 0) return 0;
  if (Math.abs(val) > Math.PI * 2 + 0.01) {
    return (val * Math.PI) / 180;
  }
  if (Number.isInteger(val) && Math.abs(val) >= 5) {
    return (val * Math.PI) / 180;
  }
  return val;
}

function parseVolumeMeshStats(raw) {
  if (raw && typeof raw === 'object') return raw;
  if (typeof raw !== 'string' || !raw.trim()) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * Reads uniform scale, 3-axis rotation, and parcel-local offset from either a hydrated API
 * sculpture object or a raw SQL row (`anchor_dx`, `mesh_stats_json`, `custom_model_scale`).
 */
function extractVolumeSculptureTransform(sc) {
  const parsedStats = parseVolumeMeshStats(sc?.meshStats || sc?.mesh_stats_json);
  const scaleCandidates = [
    sc?.scale,
    sc?.anchorOffset?.scale,
    parsedStats?.transformScale,
    sc?.customModel?.scale,
    sc?.custom_model_scale
  ];
  let scale = 1;
  for (const raw of scaleCandidates) {
    if (raw === undefined || raw === null || raw === '') continue;
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) {
      scale = Math.max(0.001, Math.min(60, n));
      break;
    }
  }
  const dx = Number(sc?.anchorOffset?.dx ?? sc?.anchor_dx ?? 0);
  const dy = Math.max(0, Number(sc?.anchorOffset?.dy ?? sc?.anchor_dy ?? 0));
  const dz = Number(sc?.anchorOffset?.dz ?? sc?.anchor_dz ?? 0);
  const yaw = Number(sc?.anchorOffset?.yaw ?? sc?.anchor_yaw ?? 0);
  const rawPitch =
    sc?.anchorOffset?.pitch !== undefined && sc?.anchorOffset?.pitch !== null
      ? sc.anchorOffset.pitch
      : parsedStats?.transformPitch ?? 0;
  const rawRoll =
    sc?.anchorOffset?.roll !== undefined && sc?.anchorOffset?.roll !== null
      ? sc.anchorOffset.roll
      : parsedStats?.transformRoll ?? 0;
  return {
    scale,
    dx: Number.isFinite(dx) ? dx : 0,
    dy: Number.isFinite(dy) ? dy : 0,
    dz: Number.isFinite(dz) ? dz : 0,
    yaw: Number.isFinite(yaw) ? yaw : 0,
    pitchDeg: Number.isFinite(Number(rawPitch)) ? Number(rawPitch) : 0,
    rollDeg: Number.isFinite(Number(rawRoll)) ? Number(rawRoll) : 0
  };
}

/**
 * Computes axis-aligned extents `{ effW, effH, effD }` for a sculpture rotated in parcel-local
 * space by Euler `(pitchDeg, yaw, rollDeg)` in YXZ order — matching `computeRotatedBoxDimensions`.
 */
function computeVolumeRotatedExtents({
  width,
  height,
  depth,
  yaw = 0,
  pitchDeg = 0,
  rollDeg = 0,
  scale = 1
}) {
  const s = Math.max(0.001, Number(scale || 1));
  const bw = Math.max(0.05, Number(width || 1)) * s;
  const bh = Math.max(0.05, Number(height || 1)) * s;
  const bd = Math.max(0.05, Number(depth || 1)) * s;

  const yawRad = normalizeVolumeYawToRadians(yaw);
  const pitchRad = (Number(pitchDeg || 0) * Math.PI) / 180;
  const rollRad = (Number(rollDeg || 0) * Math.PI) / 180;

  if (pitchRad === 0 && rollRad === 0) {
    const absC = Math.abs(Math.cos(yawRad));
    const absS = Math.abs(Math.sin(yawRad));
    return {
      effW: bw * absC + bd * absS,
      effH: bh,
      effD: bw * absS + bd * absC
    };
  }

  const cy = Math.cos(yawRad);
  const sy = Math.sin(yawRad);
  const cx = Math.cos(pitchRad);
  const sx = Math.sin(pitchRad);
  const cz = Math.cos(rollRad);
  const sz = Math.sin(rollRad);

  const m00 = cy * cz + sy * sx * sz;
  const m01 = -cy * sz + sy * sx * cz;
  const m02 = sy * cx;
  const m10 = cx * sz;
  const m11 = cx * cz;
  const m12 = -sx;
  const m20 = -sy * cz + cy * sx * sz;
  const m21 = sy * sz + cy * sx * cz;
  const m22 = cy * cx;

  return {
    effW: Math.abs(m00) * bw + Math.abs(m01) * bh + Math.abs(m02) * bd,
    effH: Math.abs(m10) * bw + Math.abs(m11) * bh + Math.abs(m12) * bd,
    effD: Math.abs(m20) * bw + Math.abs(m21) * bh + Math.abs(m22) * bd
  };
}

/**
 * Computes the 4 rotated corner coordinates [[lng, lat], ...] and closed GeoJSON ring
 * around (lat, lng) for a widthMeters x depthMeters rectangle rotated clockwise by rotationDeg.
 */
export function computeOrientedFootprintLngLat({
  lat,
  lng,
  widthMeters = LAND_VOLUME_LIMITS.defaultWidthMeters,
  depthMeters = LAND_VOLUME_LIMITS.defaultDepthMeters,
  rotationDeg = LAND_VOLUME_LIMITS.defaultRotationDeg
}) {
  const centerLat = Number(lat);
  const centerLng = Number(lng);
  const halfW = Number(widthMeters) / 2;
  const halfD = Number(depthMeters) / 2;
  const rotRad = (normalizeRotationDeg(rotationDeg) * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const mPerDegLng = metersPerDegLngAtLat(centerLat);

  // Local corners before rotation: NW, NE, SE, SW in (east, north) meters
  const localCorners = [
    [-halfW, halfD],
    [halfW, halfD],
    [halfW, -halfD],
    [-halfW, -halfD]
  ];

  const corners = localCorners.map(([x, y]) => {
    // Clockwise bearing rotation from North: east' = x*cos + y*sin, north' = -x*sin + y*cos
    const eastM = x * cosR + y * sinR;
    const northM = -x * sinR + y * cosR;
    const cLng = Number((centerLng + eastM / mPerDegLng).toFixed(7));
    const cLat = Number((centerLat + northM / METERS_PER_DEG_LAT).toFixed(7));
    return [cLng, cLat];
  });

  const ring = [...corners, corners[0]];
  return { corners, ring };
}

/**
 * Validates and normalizes 3D land volume parameters against LAND_VOLUME_LIMITS.
 */
export function validateAndNormalizeLandVolume(input = {}) {
  const errors = [];
  const centerLat = Number(input.centerLat ?? input.lat);
  const centerLng = Number(input.centerLng ?? input.lng);

  if (!Number.isFinite(centerLat) || centerLat < -85 || centerLat > 85) {
    errors.push('centerLat must be between -85 and 85.');
  }
  if (!Number.isFinite(centerLng) || centerLng < -180 || centerLng > 180) {
    errors.push('centerLng must be between -180 and 180.');
  }

  const widthMeters = Number(
    input.widthMeters !== undefined && input.widthMeters !== null && input.widthMeters !== ''
      ? input.widthMeters
      : LAND_VOLUME_LIMITS.defaultWidthMeters
  );
  const depthMeters = Number(
    input.depthMeters !== undefined && input.depthMeters !== null && input.depthMeters !== ''
      ? input.depthMeters
      : LAND_VOLUME_LIMITS.defaultDepthMeters
  );
  const rotationDeg = normalizeRotationDeg(
    input.rotationDeg !== undefined && input.rotationDeg !== null && input.rotationDeg !== ''
      ? input.rotationDeg
      : LAND_VOLUME_LIMITS.defaultRotationDeg
  );

  const hasExplicitHeight =
    input.heightMeters !== undefined && input.heightMeters !== null && input.heightMeters !== '';
  const hasExplicitZScale =
    input.zScale !== undefined && input.zScale !== null && input.zScale !== '';

  let heightMeters;
  let zScale;

  if (hasExplicitHeight) {
    heightMeters = Number(input.heightMeters);
    zScale = Number((heightMeters / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3));
  } else if (hasExplicitZScale) {
    zScale = Number(input.zScale);
    heightMeters = Number((LAND_VOLUME_LIMITS.defaultHeightMeters * zScale).toFixed(2));
  } else {
    heightMeters = LAND_VOLUME_LIMITS.defaultHeightMeters;
    zScale = LAND_VOLUME_LIMITS.defaultZScale;
  }

  const baseAltitudeM = Number.isFinite(Number(input.baseAltitudeM))
    ? Math.max(0, Math.min(2000, Number(input.baseAltitudeM)))
    : 0;

  if (
    !Number.isFinite(widthMeters) ||
    widthMeters < LAND_VOLUME_LIMITS.minWidthMeters ||
    widthMeters > LAND_VOLUME_LIMITS.maxWidthMeters
  ) {
    errors.push(
      `Width must be between ${LAND_VOLUME_LIMITS.minWidthMeters}m and ${LAND_VOLUME_LIMITS.maxWidthMeters}m.`
    );
  }
  if (
    !Number.isFinite(depthMeters) ||
    depthMeters < LAND_VOLUME_LIMITS.minDepthMeters ||
    depthMeters > LAND_VOLUME_LIMITS.maxDepthMeters
  ) {
    errors.push(
      `Depth must be between ${LAND_VOLUME_LIMITS.minDepthMeters}m and ${LAND_VOLUME_LIMITS.maxDepthMeters}m.`
    );
  }
  if (hasExplicitZScale && !hasExplicitHeight) {
    if (
      !Number.isFinite(zScale) ||
      zScale < LAND_VOLUME_LIMITS.minZScale ||
      zScale > LAND_VOLUME_LIMITS.maxZScale
    ) {
      errors.push(
        `Z-axis scale must be between ${LAND_VOLUME_LIMITS.minZScale}x and ${LAND_VOLUME_LIMITS.maxZScale}x.`
      );
    }
  }
  if (
    !Number.isFinite(heightMeters) ||
    heightMeters < LAND_VOLUME_LIMITS.minHeightMeters ||
    heightMeters > LAND_VOLUME_LIMITS.maxHeightMeters
  ) {
    errors.push(
      `Height (Z axis) must be between ${LAND_VOLUME_LIMITS.minHeightMeters}m and ${LAND_VOLUME_LIMITS.maxHeightMeters}m.`
    );
  }

  const footprintAreaSqM = Number((widthMeters * depthMeters).toFixed(2));
  const volumeCubicM = Number((footprintAreaSqM * heightMeters).toFixed(2));

  if (Number.isFinite(footprintAreaSqM) && footprintAreaSqM > LAND_VOLUME_LIMITS.maxFootprintAreaSqM) {
    errors.push(
      `Footprint area (${footprintAreaSqM.toLocaleString()} m²) exceeds maximum limit of ${LAND_VOLUME_LIMITS.maxFootprintAreaSqM.toLocaleString()} m².`
    );
  }
  if (Number.isFinite(volumeCubicM) && volumeCubicM > LAND_VOLUME_LIMITS.maxVolumeCubicM) {
    errors.push(
      `3D volume (${volumeCubicM.toLocaleString()} m³) exceeds maximum limit of ${LAND_VOLUME_LIMITS.maxVolumeCubicM.toLocaleString()} m³.`
    );
  }

  if (errors.length > 0) {
    return { ok: false, errors, volume: null };
  }

  const roundedW = Number(widthMeters.toFixed(2));
  const roundedD = Number(depthMeters.toFixed(2));
  const roundedH = Number(heightMeters.toFixed(2));
  const roundedArea = Number((roundedW * roundedD).toFixed(2));
  const roundedVol = Number((roundedArea * roundedH).toFixed(2));
  const rawGeohash =
    typeof input.geohash === 'string' && /^[0-9a-z]{6,10}$/i.test(input.geohash.trim())
      ? input.geohash.trim().toLowerCase()
      : encodeGeohash(centerLat, centerLng, 8);
  const cleanParcelId =
    typeof input.parcelId === 'string' && /^GLAND-[0-9A-Z]{6,10}$/i.test(input.parcelId.trim())
      ? input.parcelId.trim().toUpperCase()
      : `GLAND-${rawGeohash.toUpperCase()}`;

  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters: roundedW,
    depthMeters: roundedD,
    rotationDeg
  });

  return {
    ok: true,
    errors: [],
    volume: {
      parcelId: cleanParcelId,
      geohash: rawGeohash,
      centerLat: Number(centerLat.toFixed(6)),
      centerLng: Number(centerLng.toFixed(6)),
      widthMeters: roundedW,
      depthMeters: roundedD,
      heightMeters: roundedH,
      zScale: Number((roundedH / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
      rotationDeg,
      baseAltitudeM,
      footprintAreaSqM: roundedArea,
      volumeCubicM: roundedVol,
      corners,
      ring
    }
  };
}

/**
 * Derives a default 3D prism volume for legacy parcels lacking a land_volumes row.
 */
export function buildDefaultVolumeFromBounds(bounds, parcelId = '', geohash = '') {
  if (!bounds || !Array.isArray(bounds.center)) return null;
  const centerLat = Number(bounds.center[0]);
  const centerLng = Number(bounds.center[1]);
  const latSpanM = Math.abs(Number(bounds.north) - Number(bounds.south)) * METERS_PER_DEG_LAT;
  const lngSpanM =
    Math.abs(Number(bounds.east) - Number(bounds.west)) * metersPerDegLngAtLat(centerLat);
  const widthMeters = Math.max(
    LAND_VOLUME_LIMITS.minWidthMeters,
    Math.min(LAND_VOLUME_LIMITS.maxWidthMeters, Number((lngSpanM || LAND_VOLUME_LIMITS.defaultWidthMeters).toFixed(2)))
  );
  const depthMeters = Math.max(
    LAND_VOLUME_LIMITS.minDepthMeters,
    Math.min(LAND_VOLUME_LIMITS.maxDepthMeters, Number((latSpanM || LAND_VOLUME_LIMITS.defaultDepthMeters).toFixed(2)))
  );
  const heightMeters = LAND_VOLUME_LIMITS.defaultHeightMeters;
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters,
    depthMeters,
    rotationDeg: 0
  });
  const footprintAreaSqM = Number((widthMeters * depthMeters).toFixed(2));
  return {
    parcelId: parcelId || `GLAND-${String(geohash || '').toUpperCase()}`,
    geohash: String(geohash || '').toLowerCase(),
    centerLat: Number(centerLat.toFixed(6)),
    centerLng: Number(centerLng.toFixed(6)),
    widthMeters,
    depthMeters,
    heightMeters,
    zScale: LAND_VOLUME_LIMITS.defaultZScale,
    rotationDeg: 0,
    baseAltitudeM: 0,
    footprintAreaSqM,
    volumeCubicM: Number((footprintAreaSqM * heightMeters).toFixed(2)),
    corners,
    ring
  };
}

/**
 * Computes the exact 3D local bounding box (in meters) of a voxel array,
 * including half-block thickness on every face.
 * @param {Array<{ x?: number, y?: number, z?: number, scale?: number }>} voxels
 */
export function computeObjectVoxelBoundsMeters(voxels = []) {
  if (!Array.isArray(voxels) || voxels.length === 0) return null;
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  let count = 0;

  for (const v of voxels) {
    const x = Number(v?.x);
    const y = Number(v?.y);
    const z = Number(v?.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    const rawScale = Number(v?.scale);
    const scale = Number.isFinite(rawScale) && rawScale > 0 ? Math.max(0.25, Math.min(10, rawScale)) : 1;
    const half = (VOXEL_STEP * scale) / 2;
    if (x - half < minX) minX = x - half;
    if (x + half > maxX) maxX = x + half;
    if (y - half < minY) minY = y - half;
    if (y + half > maxY) maxY = y + half;
    if (z - half < minZ) minZ = z - half;
    if (z + half > maxZ) maxZ = z + half;
    count += 1;
  }

  if (count === 0) return null;

  return {
    count,
    minX: Number(minX.toFixed(4)),
    maxX: Number(maxX.toFixed(4)),
    minY: Number(minY.toFixed(4)),
    maxY: Number(maxY.toFixed(4)),
    minZ: Number(minZ.toFixed(4)),
    maxZ: Number(maxZ.toFixed(4)),
    widthMeters: Number(Math.max(VOXEL_STEP, maxX - minX).toFixed(4)),
    depthMeters: Number(Math.max(VOXEL_STEP, maxZ - minZ).toFixed(4)),
    heightMeters: Number(Math.max(VOXEL_STEP, maxY - minY).toFixed(4)),
    midX: Number(((minX + maxX) / 2).toFixed(4)),
    midY: Number(((minY + maxY) / 2).toFixed(4)),
    midZ: Number(((minZ + maxZ) / 2).toFixed(4))
  };
}

/**
 * Shifts a geographic coordinate `(lat, lng)` by local Three.js AR offsets
 * (`localX = +east`, `localZ = -north`, so `+localZ` is south).
 * @param {number} lat
 * @param {number} lng
 * @param {number} localX
 * @param {number} localZ
 */
export function offsetLatLngByLocalXZ(lat, lng, localX = 0, localZ = 0) {
  const baseLat = Number(lat);
  const baseLng = Number(lng);
  if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) {
    return { lat: baseLat, lng: baseLng };
  }
  const mPerDegLng = metersPerDegLngAtLat(baseLat);
  const east = Number(localX || 0);
  const north = -Number(localZ || 0);
  return {
    lat: Number((baseLat + north / METERS_PER_DEG_LAT).toFixed(7)),
    lng: Number((baseLng + east / mPerDegLng).toFixed(7))
  };
}

/**
 * Centers a voxel cloud horizontally on `(0, 0)` in XZ so the sculpture's local
 * origin sits at the exact center of its footprint, returning the horizontal shift
 * `(shiftX, shiftZ)` in meters so the caller can shift GPS / anchor coordinates accordingly.
 * Preserves vertical `y` coordinates intact.
 * @param {Array<any>} voxels
 */
export function centerVoxelsHorizontally(voxels = []) {
  if (!Array.isArray(voxels) || voxels.length === 0) {
    return { voxels: [], shiftX: 0, shiftZ: 0, bounds: null };
  }
  const bounds = computeObjectVoxelBoundsMeters(voxels);
  if (!bounds) {
    return { voxels: voxels.slice(), shiftX: 0, shiftZ: 0, bounds: null };
  }
  const shiftX = Number(bounds.midX || 0);
  const shiftZ = Number(bounds.midZ || 0);
  if (Math.abs(shiftX) < 1e-4 && Math.abs(shiftZ) < 1e-4) {
    return { voxels: voxels.slice(), shiftX: 0, shiftZ: 0, bounds };
  }
  const centered = voxels.map((v) => ({
    ...v,
    x: Number((Number(v.x || 0) - shiftX).toFixed(4)),
    z: Number((Number(v.z || 0) - shiftZ).toFixed(4))
  }));
  return {
    voxels: centered,
    shiftX: Number(shiftX.toFixed(4)),
    shiftZ: Number(shiftZ.toFixed(4)),
    bounds: computeObjectVoxelBoundsMeters(centered)
  };
}

/**
 * Fits a 3D Land volume centered directly on a drawn 3D object with symmetric
 * padding (default 10% on every side => 1.20x total span) in all three dimensions (W, D, H).
 * Accounts for BOTH `anchorOffset` AND the voxel cloud's actual `(midX, midZ)` centroid
 * so off-origin AR drawings always land dead-center inside their parcel footprint.
 * @param {{
 *   parcelId?: string,
 *   geohash?: string,
 *   lat?: number,
 *   lng?: number,
 *   voxels?: any[],
 *   modelBbox?: { width?: number, depth?: number, height?: number } | null,
 *   anchorOffset?: { dx?: number, dy?: number, dz?: number, yaw?: number } | null,
 *   scale?: number,
 *   paddingFraction?: number,
 *   minDimensionMeters?: number
 * }} [options]
 */
export function buildObjectFittedLandVolume({
  parcelId = '',
  geohash = '',
  lat = NaN,
  lng = NaN,
  voxels = [],
  modelBbox = null,
  anchorOffset = null,
  scale = 1,
  paddingFraction = 0.1,
  minDimensionMeters = 0.6
} = {}) {
  const baseLat = Number(lat);
  const baseLng = Number(lng);
  if (!Number.isFinite(baseLat) || !Number.isFinite(baseLng)) return null;

  const padFrac = Number.isFinite(Number(paddingFraction))
    ? Math.max(0, Math.min(1, Number(paddingFraction)))
    : 0.1;
  const padMultiplier = 1 + 2 * padFrac; // 10% padding on each side in every dimension = 1.2x

  const objScale = Number.isFinite(Number(scale)) && Number(scale) > 0 ? Number(scale) : 1;
  const dx = Number(anchorOffset?.dx || 0);
  const dz = Number(anchorOffset?.dz || 0);
  const yaw = Number(anchorOffset?.yaw || 0);
  const mPerDegLng = metersPerDegLngAtLat(baseLat);

  const bounds = computeObjectVoxelBoundsMeters(voxels);
  const modelW = Number(modelBbox?.width || 0);
  const modelD = Number(modelBbox?.depth || 0);
  const modelH = Number(modelBbox?.height || 0);
  const hasModelBbox = modelW > 0 && modelD > 0 && modelH > 0;

  // Center the land directly on the object anchor (lat, lng) + (dx, dz).
  // All 3D renderers (AR camera, 3D map layer, GeoJSON map extrusions, and 3D viewer)
  // horizontally center each voxel cloud on its own anchor, and /api/sculptures/publish
  // normalizes newly drawn voxels around (0, 0) while shifting (lat, lng) to the drawn spot.
  const centerLat = baseLat + (-dz / METERS_PER_DEG_LAT);
  const centerLng = baseLng + (dx / mPerDegLng);

  const voxelW = bounds ? bounds.widthMeters : 0;
  const voxelD = bounds ? bounds.depthMeters : 0;
  const voxelH = bounds ? bounds.heightMeters : 0;
  const rawW = hasModelBbox
    ? Math.max(voxelW, modelW * objScale)
    : (bounds ? voxelW : 1.0) * objScale;
  const rawD = hasModelBbox
    ? Math.max(voxelD, modelD * objScale)
    : (bounds ? voxelD : 1.0) * objScale;
  const rawH = hasModelBbox
    ? Math.max(voxelH, modelH * objScale)
    : (bounds ? voxelH : 1.0) * objScale;

  let widthMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxWidthMeters, rawW * padMultiplier)
  );
  let depthMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxDepthMeters, rawD * padMultiplier)
  );
  let heightMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxHeightMeters, rawH * padMultiplier)
  );

  if (widthMeters * depthMeters > LAND_VOLUME_LIMITS.maxFootprintAreaSqM) {
    const shrink = Math.sqrt(LAND_VOLUME_LIMITS.maxFootprintAreaSqM / (widthMeters * depthMeters));
    widthMeters *= shrink;
    depthMeters *= shrink;
  }
  if (widthMeters * depthMeters * heightMeters > LAND_VOLUME_LIMITS.maxVolumeCubicM) {
    heightMeters = LAND_VOLUME_LIMITS.maxVolumeCubicM / Math.max(0.1, widthMeters * depthMeters);
  }

  const roundedW = Number(widthMeters.toFixed(2));
  const roundedD = Number(depthMeters.toFixed(2));
  const roundedH = Number(heightMeters.toFixed(2));
  // Normalize anchorOffset.yaw (degrees from UI/API or legacy radians) before converting to map clockwise bearing
  const yawRad = normalizeVolumeYawToRadians(yaw);
  const rotationDeg =
    Number.isFinite(yawRad) && yawRad !== 0 ? normalizeRotationDeg((-yawRad * 180) / Math.PI) : 0;

  const resolvedGeohash =
    typeof geohash === 'string' && /^[0-9a-z]{5,10}$/i.test(geohash.trim())
      ? geohash.trim().toLowerCase()
      : encodeGeohash(centerLat, centerLng, 8);
  const resolvedParcelId =
    typeof parcelId === 'string' && parcelId.trim()
      ? parcelId.trim().toUpperCase()
      : `GLAND-${resolvedGeohash.toUpperCase()}`;

  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters: roundedW,
    depthMeters: roundedD,
    rotationDeg
  });

  const footprintAreaSqM = Number((roundedW * roundedD).toFixed(2));
  const volumeCubicM = Number((footprintAreaSqM * roundedH).toFixed(2));

  return {
    parcelId: resolvedParcelId,
    geohash: resolvedGeohash,
    centerLat: Number(centerLat.toFixed(6)),
    centerLng: Number(centerLng.toFixed(6)),
    widthMeters: roundedW,
    depthMeters: roundedD,
    heightMeters: roundedH,
    zScale: Number((roundedH / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
    rotationDeg,
    baseAltitudeM: 0,
    footprintAreaSqM,
    volumeCubicM,
    paddingFraction: padFrac,
    fitMode: 'object-padded',
    objectDimensions: {
      widthMeters: Number(rawW.toFixed(3)),
      depthMeters: Number(rawD.toFixed(3)),
      heightMeters: Number(rawH.toFixed(3))
    },
    corners,
    ring
  };
}

/**
 * Fits a centered 10%-padded 3D land volume around one or more sculptures belonging to a parcel.
 * @param {{
 *   parcelId?: string,
 *   geohash?: string,
 *   sculptures?: any[],
 *   paddingFraction?: number,
 *   minDimensionMeters?: number
 * }} [options]
 */
export function buildMultiObjectFittedLandVolume({
  parcelId = '',
  geohash = '',
  sculptures = [],
  paddingFraction = 0.1,
  minDimensionMeters = 0.6
} = {}) {
  const valid = (sculptures || []).filter(
    (sc) => sc && Number.isFinite(Number(sc.lat)) && Number.isFinite(Number(sc.lng))
  );
  if (valid.length === 0) return null;

  if (valid.length === 1) {
    const sc = valid[0];
    let voxels = sc.voxels;
    if (!Array.isArray(voxels) && typeof sc.voxels_json === 'string') {
      try {
        voxels = JSON.parse(sc.voxels_json);
      } catch {
        voxels = [];
      }
    }
    const xf = extractVolumeSculptureTransform(sc);
    return buildObjectFittedLandVolume({
      parcelId,
      geohash,
      lat: Number(sc.lat),
      lng: Number(sc.lng),
      voxels: Array.isArray(voxels) ? voxels : [],
      anchorOffset: { dx: xf.dx, dy: xf.dy, dz: xf.dz, yaw: xf.yaw },
      scale: xf.scale,
      paddingFraction,
      minDimensionMeters
    });
  }

  const padFrac = Number.isFinite(Number(paddingFraction))
    ? Math.max(0, Math.min(1, Number(paddingFraction)))
    : 0.1;
  const padMultiplier = 1 + 2 * padFrac;

  const refLat = valid.reduce((sum, s) => sum + Number(s.lat), 0) / valid.length;
  const refLng = valid.reduce((sum, s) => sum + Number(s.lng), 0) / valid.length;
  const mPerDegLng = metersPerDegLngAtLat(refLat);

  let minE = Infinity;
  let maxE = -Infinity;
  let minN = Infinity;
  let maxN = -Infinity;
  let maxRawH = 1.0;

  for (const sc of valid) {
    let voxels = sc.voxels;
    if (!Array.isArray(voxels) && typeof sc.voxels_json === 'string') {
      try {
        voxels = JSON.parse(sc.voxels_json);
      } catch {
        voxels = [];
      }
    }
    const vb = computeObjectVoxelBoundsMeters(Array.isArray(voxels) ? voxels : []);
    const xf = extractVolumeSculptureTransform(sc);
    const rotExtents = computeVolumeRotatedExtents({
      width: vb ? vb.widthMeters : 1.0,
      height: vb ? vb.heightMeters : 1.0,
      depth: vb ? vb.depthMeters : 1.0,
      yaw: xf.yaw,
      pitchDeg: xf.pitchDeg,
      rollDeg: xf.rollDeg,
      scale: xf.scale
    });
    if (xf.dy + rotExtents.effH > maxRawH) maxRawH = xf.dy + rotExtents.effH;

    const effHalfW = rotExtents.effW / 2;
    const effHalfD = rotExtents.effD / 2;
    const e = (Number(sc.lng) - refLng) * mPerDegLng + xf.dx;
    const n = (Number(sc.lat) - refLat) * METERS_PER_DEG_LAT - xf.dz;
    if (e - effHalfW < minE) minE = e - effHalfW;
    if (e + effHalfW > maxE) maxE = e + effHalfW;
    if (n - effHalfD < minN) minN = n - effHalfD;
    if (n + effHalfD > maxN) maxN = n + effHalfD;
  }

  const rawW = Math.max(minDimensionMeters / padMultiplier, maxE - minE);
  const rawD = Math.max(minDimensionMeters / padMultiplier, maxN - minN);
  const centerEast = (minE + maxE) / 2;
  const centerNorth = (minN + maxN) / 2;
  const centerLat = refLat + centerNorth / METERS_PER_DEG_LAT;
  const centerLng = refLng + centerEast / mPerDegLng;

  let widthMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxWidthMeters, rawW * padMultiplier)
  );
  let depthMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxDepthMeters, rawD * padMultiplier)
  );
  let heightMeters = Math.max(
    minDimensionMeters,
    Math.min(LAND_VOLUME_LIMITS.maxHeightMeters, maxRawH * padMultiplier)
  );

  if (widthMeters * depthMeters > LAND_VOLUME_LIMITS.maxFootprintAreaSqM) {
    const shrink = Math.sqrt(LAND_VOLUME_LIMITS.maxFootprintAreaSqM / (widthMeters * depthMeters));
    widthMeters *= shrink;
    depthMeters *= shrink;
  }
  if (widthMeters * depthMeters * heightMeters > LAND_VOLUME_LIMITS.maxVolumeCubicM) {
    heightMeters = LAND_VOLUME_LIMITS.maxVolumeCubicM / Math.max(0.1, widthMeters * depthMeters);
  }

  const roundedW = Number(widthMeters.toFixed(2));
  const roundedD = Number(depthMeters.toFixed(2));
  const roundedH = Number(heightMeters.toFixed(2));
  const resolvedGeohash =
    typeof geohash === 'string' && /^[0-9a-z]{5,10}$/i.test(geohash.trim())
      ? geohash.trim().toLowerCase()
      : encodeGeohash(centerLat, centerLng, 8);
  const resolvedParcelId =
    typeof parcelId === 'string' && parcelId.trim()
      ? parcelId.trim().toUpperCase()
      : `GLAND-${resolvedGeohash.toUpperCase()}`;

  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters: roundedW,
    depthMeters: roundedD,
    rotationDeg: 0
  });
  const footprintAreaSqM = Number((roundedW * roundedD).toFixed(2));
  const volumeCubicM = Number((footprintAreaSqM * roundedH).toFixed(2));

  return {
    parcelId: resolvedParcelId,
    geohash: resolvedGeohash,
    centerLat: Number(centerLat.toFixed(6)),
    centerLng: Number(centerLng.toFixed(6)),
    widthMeters: roundedW,
    depthMeters: roundedD,
    heightMeters: roundedH,
    zScale: Number((roundedH / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
    rotationDeg: 0,
    baseAltitudeM: 0,
    footprintAreaSqM,
    volumeCubicM,
    paddingFraction: padFrac,
    fitMode: 'object-padded',
    corners,
    ring
  };
}

/**
 * Ensures an existing land volume genuinely encloses all visible voxel sculptures on it.
 * Repairs legacy parcels minted when `buildObjectFittedLandVolume` omitted `(midX, midZ)`
 * so artworks never render outside their parcel boundaries.
 * @param {any} volume
 * @param {any[]} sculptures
 * @param {{ paddingFraction?: number }} [options]
 */
export function ensureLandVolumeFitsSculptures(
  volume,
  sculptures = [],
  { paddingFraction = 0.1 } = {}
) {
  if (!volume || !Array.isArray(sculptures) || sculptures.length === 0) return volume;
  const cLat = Number(volume.centerLat);
  const cLng = Number(volume.centerLng);
  const volW = Number(volume.widthMeters);
  const volD = Number(volume.depthMeters);
  const volH = Number(volume.heightMeters || 1);
  if (
    !Number.isFinite(cLat) ||
    !Number.isFinite(cLng) ||
    !Number.isFinite(volW) ||
    !Number.isFinite(volD) ||
    volW <= 0 ||
    volD <= 0
  ) {
    return volume;
  }

  const mPerDegLng = metersPerDegLngAtLat(cLat);
  const rotRad = (Number(volume.rotationDeg || 0) * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);

  let anyOutside = false;
  let minU = Infinity;
  let maxU = -Infinity;
  let minV = Infinity;
  let maxV = -Infinity;
  let maxSculptureH = 0;
  let checkedCount = 0;

  for (const sc of sculptures) {
    if (!sc || sc.hidden) continue;
    const sLat = Number(sc.lat);
    const sLng = Number(sc.lng);
    if (!Number.isFinite(sLat) || !Number.isFinite(sLng)) continue;

    let voxels = sc.voxels;
    if (!Array.isArray(voxels) && typeof sc.voxels_json === 'string') {
      try {
        voxels = JSON.parse(sc.voxels_json);
      } catch {
        voxels = [];
      }
    }
    if (!Array.isArray(voxels) || voxels.length === 0) continue;

    const vb = computeObjectVoxelBoundsMeters(voxels);
    if (!vb) continue;

    // Resolve true saved scale (including mesh_stats_json.transformScale), degree/radian yaw, and pitch/roll
    const xf = extractVolumeSculptureTransform(sc);
    const rotExtents = computeVolumeRotatedExtents({
      width: vb.widthMeters,
      height: vb.heightMeters,
      depth: vb.depthMeters,
      yaw: xf.yaw,
      pitchDeg: xf.pitchDeg,
      rollDeg: xf.rollDeg,
      scale: xf.scale
    });
    const effHalfW = rotExtents.effW * 0.5;
    const effHalfD = rotExtents.effD * 0.5;
    const objTopH = xf.dy + rotExtents.effH;
    if (objTopH > maxSculptureH) maxSculptureH = objTopH;

    // Project base (sLat, sLng) into the parcel's rotated (u=localEast, v=localNorth) frame FIRST,
    // then apply parcel-local (dx, -dz) identically to sculpturePlacement.mjs & map3dSculptureLayer.js.
    const baseEast = (sLng - cLng) * mPerDegLng;
    const baseNorth = (sLat - cLat) * METERS_PER_DEG_LAT;
    const baseU = baseEast * cosR - baseNorth * sinR;
    const baseV = baseEast * sinR + baseNorth * cosR;
    const uCenter = baseU + xf.dx;
    const vCenter = baseV - xf.dz;

    const scMinU = uCenter - effHalfW;
    const scMaxU = uCenter + effHalfW;
    const scMinV = vCenter - effHalfD;
    const scMaxV = vCenter + effHalfD;

    if (scMinU < minU) minU = scMinU;
    if (scMaxU > maxU) maxU = scMaxU;
    if (scMinV < minV) minV = scMinV;
    if (scMaxV > maxV) maxV = scMaxV;
    if (
      Math.abs(scMinU) > volW / 2 + 0.08 ||
      Math.abs(scMaxU) > volW / 2 + 0.08 ||
      Math.abs(scMinV) > volD / 2 + 0.08 ||
      Math.abs(scMaxV) > volD / 2 + 0.08
    ) {
      anyOutside = true;
    }
    checkedCount += 1;
  }

  if (checkedCount === 0 || !anyOutside) return volume;

  // Expand the parcel footprint in its own rotated frame (strictly preserving volume.rotationDeg so
  // parcel-local offsets & map3dSculptureLayer transforms remain 100% consistent with saved data).
  const padFrac = Math.max(0, Math.min(1, Number(paddingFraction || 0.1)));
  const spanU = Math.max(0.5, maxU - minU);
  const spanV = Math.max(0.5, maxV - minV);
  const padU = Math.max(0.25, spanU * padFrac);
  const padV = Math.max(0.25, spanV * padFrac);

  const nextMinU = Math.min(-volW / 2, minU - padU);
  const nextMaxU = Math.max(volW / 2, maxU + padU);
  const nextMinV = Math.min(-volD / 2, minV - padV);
  const nextMaxV = Math.max(volD / 2, maxV + padV);

  const shiftU = (nextMinU + nextMaxU) / 2;
  const shiftV = (nextMinV + nextMaxV) / 2;
  const shiftE = shiftU * cosR + shiftV * sinR;
  const shiftN = -shiftU * sinR + shiftV * cosR;

  const nextLat = cLat + shiftN / METERS_PER_DEG_LAT;
  const nextLng = cLng + shiftE / mPerDegLng;
  let nextW = Math.min(LAND_VOLUME_LIMITS.maxWidthMeters, nextMaxU - nextMinU);
  let nextD = Math.min(LAND_VOLUME_LIMITS.maxDepthMeters, nextMaxV - nextMinV);
  let nextH = Math.min(
    LAND_VOLUME_LIMITS.maxHeightMeters,
    Math.max(volH, maxSculptureH * (1 + 2 * padFrac))
  );

  if (nextW * nextD > LAND_VOLUME_LIMITS.maxFootprintAreaSqM) {
    const shrink = Math.sqrt(LAND_VOLUME_LIMITS.maxFootprintAreaSqM / (nextW * nextD));
    nextW *= shrink;
    nextD *= shrink;
  }
  const roundedW = Number(nextW.toFixed(2));
  const roundedD = Number(nextD.toFixed(2));
  const roundedH = Number(nextH.toFixed(2));
  const rotationDeg = normalizeRotationDeg(volume.rotationDeg || 0);
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: nextLat,
    lng: nextLng,
    widthMeters: roundedW,
    depthMeters: roundedD,
    rotationDeg
  });
  const footprintAreaSqM = Number((roundedW * roundedD).toFixed(2));
  return {
    ...volume,
    centerLat: Number(nextLat.toFixed(6)),
    centerLng: Number(nextLng.toFixed(6)),
    widthMeters: roundedW,
    depthMeters: roundedD,
    heightMeters: roundedH,
    zScale: Number((roundedH / LAND_VOLUME_LIMITS.defaultHeightMeters).toFixed(3)),
    footprintAreaSqM,
    volumeCubicM: Number((footprintAreaSqM * roundedH).toFixed(2)),
    corners,
    ring
  };
}

function toLocalMetersCorners(vol, originLat, originLng) {
  const mPerDegLng = metersPerDegLngAtLat(originLat);
  const ring = Array.isArray(vol?.corners) && vol.corners.length >= 4
    ? vol.corners
    : computeOrientedFootprintLngLat({
        lat: vol.centerLat,
        lng: vol.centerLng,
        widthMeters: vol.widthMeters,
        depthMeters: vol.depthMeters,
        rotationDeg: vol.rotationDeg || 0
      }).corners;
  return ring.slice(0, 4).map(([cLng, cLat]) => [
    (Number(cLng) - originLng) * mPerDegLng,
    (Number(cLat) - originLat) * METERS_PER_DEG_LAT
  ]);
}

function getPolygonAxes(pts) {
  const axes = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i];
    const b = pts[(i + 1) % pts.length];
    const ex = b[0] - a[0];
    const ey = b[1] - a[1];
    const len = Math.hypot(ex, ey);
    if (len > 1e-6) {
      axes.push([-ey / len, ex / len]);
    }
  }
  return axes;
}

function projectPolygon(pts, axis) {
  let min = Infinity;
  let max = -Infinity;
  for (const p of pts) {
    const d = p[0] * axis[0] + p[1] * axis[1];
    if (d < min) min = d;
    if (d > max) max = d;
  }
  return [min, max];
}

/**
 * 2D Separating Axis Theorem check for two oriented rectangular land footprints.
 * Uses a 0.15m edge tolerance so snapped edge-to-edge adjacent plots do not collide.
 */
export function footprintsOverlap(volA, volB, edgeToleranceMeters = 0.15) {
  if (!volA || !volB) return false;
  const originLat = Number(volA.centerLat);
  const originLng = Number(volA.centerLng);
  if (!Number.isFinite(originLat) || !Number.isFinite(originLng)) return false;

  const ptsA = toLocalMetersCorners(volA, originLat, originLng);
  const ptsB = toLocalMetersCorners(volB, originLat, originLng);
  const axes = [...getPolygonAxes(ptsA), ...getPolygonAxes(ptsB)];

  for (const axis of axes) {
    const [minA, maxA] = projectPolygon(ptsA, axis);
    const [minB, maxB] = projectPolygon(ptsB, axis);
    const overlap = Math.min(maxA, maxB) - Math.max(minA, minB);
    if (overlap <= edgeToleranceMeters) {
      return false;
    }
  }
  return true;
}

function distPointToSegment2D(px, py, ax, ay, bx, by) {
  const vx = bx - ax;
  const vy = by - ay;
  const lenSq = vx * vx + vy * vy;
  if (lenSq <= 1e-9) return Math.hypot(px - ax, py - ay);
  const t = Math.max(0, Math.min(1, ((px - ax) * vx + (py - ay) * vy) / lenSq));
  return Math.hypot(px - (ax + t * vx), py - (ay + t * vy));
}

/**
 * Exact 2D distance in meters from `(lat, lng)` to the nearest boundary edge of an oriented
 * land footprint (`volume`). Returns `0` when `(lat, lng)` lies inside the footprint polygon.
 */
export function distanceToLandFootprintMeters(lat, lng, volume) {
  const nLat = Number(lat);
  const nLng = Number(lng);
  if (!Number.isFinite(nLat) || !Number.isFinite(nLng) || !volume) {
    return Number.POSITIVE_INFINITY;
  }
  const pts = toLocalMetersCorners(volume, nLat, nLng);
  if (!Array.isArray(pts) || pts.length < 3) {
    return Number.POSITIVE_INFINITY;
  }

  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i++) {
    const [xi, yi] = pts[i];
    const [xj, yj] = pts[j];
    const intersects = yi > 0 !== yj > 0 && 0 < ((xj - xi) * (0 - yi)) / (yj - yi) + xi;
    if (intersects) inside = !inside;
  }
  if (inside) return 0;

  let minD = Number.POSITIVE_INFINITY;
  for (let i = 0; i < pts.length; i++) {
    const [ax, ay] = pts[i];
    const [bx, by] = pts[(i + 1) % pts.length];
    const d = distPointToSegment2D(0, 0, ax, ay, bx, by);
    if (d < minD) minD = d;
  }
  return Number(minD.toFixed(3));
}

/**
 * Returns `true` when `(lat, lng)` is inside (or within `edgeToleranceMeters` of) `volume`.
 */
export function isPointInLandFootprint(lat, lng, volume, edgeToleranceMeters = 0.25) {
  const distM = distanceToLandFootprintMeters(lat, lng, volume);
  return Number.isFinite(distM) && distM <= Math.max(0, Number(edgeToleranceMeters) || 0);
}

function reconstructParcelVolumeFromDbRow(row) {
  if (!row || !row.parcel_id) return null;
  const volW = Number(row.width_meters);
  const volD = Number(row.depth_meters);
  const volLat = Number(row.vol_center_lat ?? row.center_lat);
  const volLng = Number(row.vol_center_lng ?? row.center_lng);
  if (
    Number.isFinite(volW) &&
    volW > 0 &&
    Number.isFinite(volD) &&
    volD > 0 &&
    Number.isFinite(volLat) &&
    Number.isFinite(volLng)
  ) {
    let corners = [];
    try {
      const parsed = JSON.parse(row.corners_json || '[]');
      if (Array.isArray(parsed) && parsed.length >= 4) corners = parsed;
    } catch {
      corners = [];
    }
    const rotDeg = normalizeRotationDeg(row.rotation_deg || 0);
    if (corners.length < 4) {
      corners = computeOrientedFootprintLngLat({
        lat: volLat,
        lng: volLng,
        widthMeters: volW,
        depthMeters: volD,
        rotationDeg: rotDeg
      }).corners;
    }
    return {
      parcelId: row.parcel_id,
      geohash: row.geohash || '',
      centerLat: volLat,
      centerLng: volLng,
      widthMeters: volW,
      depthMeters: volD,
      heightMeters: Number(row.height_meters) > 0 ? Number(row.height_meters) : LAND_VOLUME_LIMITS.defaultHeightMeters,
      rotationDeg: rotDeg,
      footprintAreaSqM: Number((volW * volD).toFixed(2)),
      corners
    };
  }
  if (row.geohash) {
    return buildDefaultVolumeFromBounds(
      decodeGeohashBounds(row.geohash),
      row.parcel_id,
      row.geohash
    );
  }
  return null;
}

export const PUBLISH_STRICT_INSIDE_MAX_DISTANCE_M = 0.35;
export const PUBLISH_EDGE_LAND_MAX_DISTANCE_M = 6.0;
export const PUBLISH_SAME_GEOHASH_EDGE_MAX_DISTANCE_M = 12.0;

const GEOHASH_BASE32_UPPER = '0123456789BCDEFGHJKMNPQRSTUVWXYZ';

/**
 * Allocates a distinct non-colliding `GLAND-<10-char>` parcel ID inside the same
 * 8-char geohash cell when a user explicitly chooses to mint a new Land near an
 * existing Land without overlapping its footprint.
 */
function allocateDistinctNearbyParcelId(lat, lng, fallbackDefaultId, existingParcelIds) {
  const taken = new Set(
    Array.from(existingParcelIds || []).map((id) => String(id || '').trim().toUpperCase())
  );
  if (fallbackDefaultId) {
    taken.add(String(fallbackDefaultId).trim().toUpperCase());
  }
  const base10 =
    Number.isFinite(lat) && Number.isFinite(lng)
      ? encodeGeohash(lat, lng, 10).toUpperCase()
      : String(fallbackDefaultId || '')
          .replace(/^GLAND-/i, '')
          .toUpperCase()
          .padEnd(10, '0')
          .slice(0, 10);
  const primary = `GLAND-${base10}`;
  if (base10.length >= 6 && !taken.has(primary)) {
    return primary;
  }
  const prefix9 = base10.slice(0, 9);
  for (let i = 0; i < GEOHASH_BASE32_UPPER.length; i += 1) {
    const candidate = `GLAND-${prefix9}${GEOHASH_BASE32_UPPER[i]}`;
    if (!taken.has(candidate)) return candidate;
  }
  const prefix8 = base10.slice(0, 8);
  for (let i = 0; i < GEOHASH_BASE32_UPPER.length; i += 1) {
    for (let j = 0; j < GEOHASH_BASE32_UPPER.length; j += 1) {
      const candidate = `GLAND-${prefix8}${GEOHASH_BASE32_UPPER[i]}${GEOHASH_BASE32_UPPER[j]}`;
      if (!taken.has(candidate)) return candidate;
    }
  }
  return primary;
}

/**
 * Estimates how many meters the user needs to step away from `existingVol` so
 * their proposed object-fitted `fittedVolume` clears the existing Land footprint.
 */
function estimateOverlapClearanceMeters(fittedVolume, existingVol, artDistM = 0) {
  if (!fittedVolume || !existingVol) return 1.5;
  const exLat = Number(existingVol.centerLat);
  const exLng = Number(existingVol.centerLng);
  const fitLat = Number(fittedVolume.centerLat);
  const fitLng = Number(fittedVolume.centerLng);
  if (
    Number.isFinite(exLat) &&
    Number.isFinite(exLng) &&
    Number.isFinite(fitLat) &&
    Number.isFinite(fitLng) &&
    Array.isArray(fittedVolume.corners) &&
    fittedVolume.corners.length >= 3 &&
    Array.isArray(existingVol.corners) &&
    existingVol.corners.length >= 3
  ) {
    const mPerDegLng = metersPerDegLngAtLat((exLat + fitLat) / 2);
    let dx = (fitLng - exLng) * mPerDegLng;
    let dy = (fitLat - exLat) * METERS_PER_DEG_LAT;
    const len = Math.hypot(dx, dy);
    if (len > 0.01) {
      dx /= len;
      dy /= len;
      const project = (corners) => {
        let minP = Number.POSITIVE_INFINITY;
        let maxP = Number.NEGATIVE_INFINITY;
        for (const c of corners) {
          if (!Array.isArray(c) || c.length < 2) continue;
          const px = (Number(c[0]) - exLng) * mPerDegLng;
          const py = (Number(c[1]) - exLat) * METERS_PER_DEG_LAT;
          const proj = px * dx + py * dy;
          if (proj < minP) minP = proj;
          if (proj > maxP) maxP = proj;
        }
        return { minP, maxP };
      };
      const exSpan = project(existingVol.corners);
      const fitSpan = project(fittedVolume.corners);
      if (Number.isFinite(exSpan.maxP) && Number.isFinite(fitSpan.minP)) {
        const penetration = exSpan.maxP - fitSpan.minP;
        if (penetration > 0) {
          const rounded = Math.ceil((penetration + 0.25) * 2) / 2;
          return Number(Math.min(30, Math.max(0.5, rounded)).toFixed(1));
        }
      }
    }
  }
  const fitHalf = 0.5 * Math.max(Number(fittedVolume.widthMeters) || 1, Number(fittedVolume.depthMeters) || 1);
  const rawDist = Number.isFinite(artDistM) ? artDistM : 0;
  const fallback = Math.ceil(Math.max(0.5, fitHalf - rawDist + 0.35) * 2) / 2;
  return Number(Math.min(30, Math.max(0.5, fallback)).toFixed(1));
}

/**
 * Resolves the authoritative Land parcel for a mobile AR sculpture publish.
 * Guarantees that publishing inside (or overlapping) an existing active land ALWAYS
 * attaches the sculpture to that existing land (or blocks with `blockedOverlap: true`)
 * rather than minting a nested or overlapping new land parcel.
 *
 * When `preferNewLand` is `true` (user explicitly chose "Mint New Land" on the edge of
 * a nearby land or is publishing in open space), strictly contained publishes (`<= 0.35m`)
 * still attach to the containing land, overlapping footprints return `blockedOverlap: true`
 * with `reason: 'new_land_overlaps_existing'` instead of silently hijacking the neighbor,
 * and non-overlapping spots in the same 8-char geohash cell receive a distinct 10-char
 * `GLAND-...` parcel ID while preserving the canonical 8-char `geohash`.
 *
 * @param {{ all: (sql: string, params?: any[]) => Promise<any[]> }} db
 * @param {{
 *   lat?: number,
 *   lng?: number,
 *   userLat?: number | null,
 *   userLng?: number | null,
 *   defaultParcelId?: string,
 *   defaultGeohash?: string,
 *   requestedParcelId?: string,
 *   fittedVolume?: any,
 *   preferNewLand?: boolean,
 *   edgeRequestMaxMeters?: number
 * }} [params]
 */
export async function resolveMobilePublishParcel(
  db,
  {
    lat = NaN,
    lng = NaN,
    userLat = null,
    userLng = null,
    defaultParcelId = '',
    defaultGeohash = '',
    requestedParcelId = '',
    fittedVolume = null,
    preferNewLand = false,
    edgeRequestMaxMeters = PUBLISH_EDGE_LAND_MAX_DISTANCE_M
  } = {}
) {
  const artLat = Number(lat);
  const artLng = Number(lng);
  const uLat = Number.isFinite(Number(userLat)) ? Number(userLat) : artLat;
  const uLng = Number.isFinite(Number(userLng)) ? Number(userLng) : artLng;
  const cleanDefaultGeohash = String(defaultGeohash || '').trim().toLowerCase()
    || (Number.isFinite(artLat) && Number.isFinite(artLng) ? encodeGeohash(artLat, artLng, 8) : '');
  const cleanDefaultId = String(defaultParcelId || '').trim().toUpperCase()
    || (cleanDefaultGeohash ? `GLAND-${cleanDefaultGeohash.toUpperCase()}` : '');
  const cleanRequestedId = String(requestedParcelId || '').trim().toUpperCase();
  const wantsNewLand = Boolean(preferNewLand);
  const maxRequestedDistM = Math.max(
    3.5,
    Number.isFinite(Number(edgeRequestMaxMeters))
      ? Number(edgeRequestMaxMeters)
      : PUBLISH_EDGE_LAND_MAX_DISTANCE_M
  );

  const defaultResult = {
    matchedExisting: false,
    blockedOverlap: false,
    reason: 'new_land',
    parcelId: cleanDefaultId,
    geohash: cleanDefaultGeohash,
    parcelBounds: cleanDefaultGeohash ? decodeGeohashBounds(cleanDefaultGeohash) : null,
    parcelRow: null,
    volume: null,
    displayName: '',
    conflictingParcelId: '',
    conflictingLandName: '',
    overlapClearanceMeters: null
  };

  if (!db || typeof db.all !== 'function' || !Number.isFinite(artLat) || !Number.isFinite(artLng)) {
    return defaultResult;
  }

  const refLat = Number.isFinite(uLat) ? (artLat + uLat) / 2 : artLat;
  const refLng = Number.isFinite(uLng) ? (artLng + uLng) / 2 : artLng;
  const latSpan = 0.006; // ~660m N/S
  const lngSpan = 0.012; // ~1000m E/W at mid-latitudes

  const rows = await db
    .all(
      `SELECT lp.parcel_id, lp.geohash,
              lp.center_lat AS parcel_center_lat, lp.center_lng AS parcel_center_lng,
              lp.first_claimant_sub, lp.first_claimant_address,
              lp.latest_claimant_address, lp.sculpture_count,
              lv.center_lat AS vol_center_lat, lv.center_lng AS vol_center_lng,
              lv.width_meters, lv.depth_meters, lv.height_meters,
              lv.rotation_deg, lv.corners_json,
              COALESCE(st.status, 'awakened') AS steward_status,
              COALESCE(st.steward_sub, '') AS steward_sub,
              COALESCE(st.steward_address, '') AS steward_address,
              pc.custom_name AS custom_name,
              (SELECT s.title FROM sculptures s
               WHERE s.parcel_id = lp.parcel_id AND s.hidden = 0
               ORDER BY s.created_at ASC LIMIT 1) AS first_sculpture_title
       FROM land_parcels lp
       LEFT JOIN land_volumes lv ON lv.parcel_id = lp.parcel_id
       LEFT JOIN land_steward_state st ON st.parcel_id = lp.parcel_id
       LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
       WHERE COALESCE(st.status, 'awakened') != 'expired'
         AND (
           (COALESCE(lv.center_lat, lp.center_lat) BETWEEN ? AND ?
            AND COALESCE(lv.center_lng, lp.center_lng) BETWEEN ? AND ?)
           OR lp.parcel_id = ?
           OR lp.parcel_id = ?
         )`,
      [
        refLat - latSpan,
        refLat + latSpan,
        refLng - lngSpan,
        refLng + lngSpan,
        cleanDefaultId,
        cleanRequestedId || cleanDefaultId
      ]
    )
    .catch(() => []);

  if (!Array.isArray(rows) || rows.length === 0) {
    return defaultResult;
  }

  const candidates = rows.map((row) => {
    const vol = reconstructParcelVolumeFromDbRow(row);
    const artDistM = vol ? distanceToLandFootprintMeters(artLat, artLng, vol) : Number.POSITIVE_INFINITY;
    const userDistM = vol ? distanceToLandFootprintMeters(uLat, uLng, vol) : Number.POSITIVE_INFINITY;
    const minDistM = Math.min(artDistM, userDistM);
    const areaSqM = Number(vol?.footprintAreaSqM || 0) || Number.POSITIVE_INFINITY;
    const displayName = resolveLandDisplayName(
      {
        customName: row.custom_name || '',
        firstSculptureTitle: row.first_sculpture_title || ''
      },
      { fallback: '' }
    );
    const isRequested = Boolean(cleanRequestedId && row.parcel_id === cleanRequestedId);
    const overlapsFitted = Boolean(fittedVolume && vol && footprintsOverlap(fittedVolume, vol, 0.15));
    return {
      parcelId: row.parcel_id,
      geohash: String(row.geohash || '').trim().toLowerCase() || cleanDefaultGeohash,
      row,
      vol,
      artDistM,
      userDistM,
      minDistM,
      areaSqM,
      displayName,
      isRequested,
      overlapsFitted
    };
  });

  const buildMatched = (chosen, reason) => ({
    matchedExisting: true,
    blockedOverlap: false,
    reason,
    parcelId: chosen.parcelId,
    geohash: chosen.geohash,
    parcelBounds: chosen.geohash ? decodeGeohashBounds(chosen.geohash) : defaultResult.parcelBounds,
    parcelRow: chosen.row,
    volume: chosen.vol,
    displayName: chosen.displayName,
    conflictingParcelId: '',
    conflictingLandName: '',
    overlapClearanceMeters: null
  });

  // 1. Direct physical containment: either the sculpture center or the user is inside an existing land.
  const containing = candidates.filter((c) => c.minDistM <= PUBLISH_STRICT_INSIDE_MAX_DISTANCE_M);
  if (containing.length > 0) {
    containing.sort((a, b) => {
      if (a.isRequested !== b.isRequested) return a.isRequested ? -1 : 1;
      const aStrict = a.minDistM === 0;
      const bStrict = b.minDistM === 0;
      if (aStrict !== bStrict) return aStrict ? -1 : 1;
      if (a.minDistM !== b.minDistM) return a.minDistM - b.minDistM;
      return a.areaSqM - b.areaSqM;
    });
    return buildMatched(containing[0], 'inside_existing_land');
  }

  // 2. Client explicitly indicated the active/edge land to add art to (within edge toggle range,
  //    same 8-char geohash cell within 12m, or overlapping footprint).
  if (cleanRequestedId && !wantsNewLand) {
    const reqMatch = candidates.find(
      (c) =>
        c.isRequested &&
        (c.minDistM <= maxRequestedDistM ||
          c.overlapsFitted ||
          (cleanDefaultGeohash &&
            c.geohash === cleanDefaultGeohash &&
            c.minDistM <= PUBLISH_SAME_GEOHASH_EDGE_MAX_DISTANCE_M))
    );
    if (reqMatch) {
      return buildMatched(reqMatch, 'requested_existing_land');
    }
  }

  // 3. Object-fitted new land footprint would overlap an existing land.
  const overlapping = candidates.filter((c) => c.overlapsFitted);
  if (overlapping.length > 0) {
    overlapping.sort((a, b) => {
      if (a.isRequested !== b.isRequested) return a.isRequested ? -1 : 1;
      return a.minDistM - b.minDistM;
    });
    const top = overlapping[0];
    const clearanceM = estimateOverlapClearanceMeters(fittedVolume, top.vol, top.artDistM);
    if (wantsNewLand) {
      return {
        ...defaultResult,
        blockedOverlap: true,
        reason: 'new_land_overlaps_existing',
        conflictingParcelId: top.parcelId,
        conflictingLandName: top.displayName || 'an existing Land',
        overlapClearanceMeters: clearanceM
      };
    }
    if (top.minDistM <= 4.5) {
      return buildMatched(top, 'overlapping_existing_land');
    }
    return {
      ...defaultResult,
      blockedOverlap: true,
      reason: 'footprint_overlap',
      conflictingParcelId: top.parcelId,
      conflictingLandName: top.displayName || 'an existing Land',
      overlapClearanceMeters: clearanceM
    };
  }

  // 4. Exact geohash parcel already exists in land_parcels (non-expired).
  const sameId = candidates.find((c) => c.parcelId === cleanDefaultId);
  if (sameId) {
    if (wantsNewLand) {
      const distinctParcelId = allocateDistinctNearbyParcelId(
        artLat,
        artLng,
        cleanDefaultId,
        candidates.map((c) => c.parcelId)
      );
      return {
        ...defaultResult,
        parcelId: distinctParcelId,
        geohash: cleanDefaultGeohash,
        reason: 'new_land_distinct_parcel'
      };
    }
    return buildMatched(sameId, 'same_parcel_id');
  }

  return defaultResult;
}

/**
 * Turns a custom land title into a clean URL-safe slug (e.g. "Civic Neon Plaza" -> "civic-neon-plaza").
 */
export function slugifyLandTitle(name = '') {
  return String(name || '')
    .toLowerCase()
    .trim()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
}

const PARCEL_ID_TOKEN_RE = /^GLAND-[0-9A-Z]{4,16}$/i;

/**
 * Parses a shared parcel ID or friendly slug from URL search params
 * (?parcel=..., ?land=..., ?p=..., ?l=..., ?slug=...) or pathnames
 * (/p/<token>, /l/<token>, /land/<token>, /share/land/<token>).
 */
export function parseParcelParamFromLocation(search = '', pathname = '') {
  try {
    const params = new URLSearchParams(String(search || ''));
    const rawParcel = String(params.get('parcel') || '').trim();
    const rawLand = String(
      params.get('land') || params.get('p') || params.get('l') || ''
    ).trim();
    const rawSlug = String(params.get('slug') || '').trim();

    const primaryToken = rawParcel || rawLand;
    if (primaryToken) {
      if (rawParcel || PARCEL_ID_TOKEN_RE.test(primaryToken)) {
        return { parcelId: primaryToken.toUpperCase(), slug: rawSlug };
      }
      return { parcelId: '', slug: rawSlug || primaryToken.toLowerCase() };
    }
    if (rawSlug) {
      return { parcelId: '', slug: rawSlug };
    }
    const pathMatch = String(pathname || '').match(
      /\/(?:p|l|land|share\/land)\/([^/?#]+)\/?$/i
    );
    if (pathMatch) {
      const token = decodeURIComponent(pathMatch[1]).trim();
      if (PARCEL_ID_TOKEN_RE.test(token)) {
        return { parcelId: token.toUpperCase(), slug: '' };
      }
      if (token) {
        return { parcelId: '', slug: token.toLowerCase() };
      }
    }
  } catch {
    // ignore malformed URL params
  }
  return { parcelId: '', slug: '' };
}

/**
 * Computes an updated browser URL when a land is loaded or renamed while viewing a land deep link.
 * Preserves the immutable parcelId (never breaks links on rename) and keeps the friendly slug
 * synced with the live land name. Returns '' when the current URL is not a land deep link.
 */
export function buildSyncedLandLocationUrl(currentHref = '', parcel = null) {
  try {
    const parcelId = String(parcel?.parcelId || '').trim().toUpperCase();
    if (!currentHref || !parcelId) return '';
    const url = new URL(String(currentHref));
    const parsed = parseParcelParamFromLocation(url.search, url.pathname);
    if (!parsed.parcelId && !parsed.slug) return '';

    const nextSlug = slugifyLandTitle(parcel?.customName || '');
    const hadLandParam = url.searchParams.has('land');
    const hadShortParam = url.searchParams.has('p') || url.searchParams.has('l');
    const isLandPath = /\/(?:p|l|land|share\/land)\/[^/?#]+\/?$/i.test(url.pathname);

    if (isLandPath) {
      url.pathname = '/';
    }
    if (hadLandParam && !url.searchParams.has('parcel')) {
      url.searchParams.set('land', parcelId);
    } else {
      url.searchParams.set('parcel', parcelId);
      if (hadLandParam) url.searchParams.delete('land');
    }
    if (hadShortParam) {
      url.searchParams.delete('p');
      url.searchParams.delete('l');
    }
    if (nextSlug) {
      url.searchParams.set('slug', nextSlug);
    } else {
      url.searchParams.delete('slug');
    }
    return url.toString();
  } catch {
    return '';
  }
}

/**
 * Builds a shareable parcel link. When `compact: true` (minted parcels), produces a clean
 * slugged visit link (`?parcel=GLAND-...&slug=...`). Otherwise carries full draft 3D bounds.
 */
export function buildParcelShareUrl({
  origin = 'https://spray.land',
  pathname = '/',
  parcelId = '',
  lat = undefined,
  lng = undefined,
  volume = null,
  customName = '',
  compact = false
} = {}) {
  const baseOrigin = String(origin || 'https://spray.land').replace(/\/$/, '');
  const cleanPath = pathname.startsWith('/') ? pathname : `/${pathname}`;
  const url = new URL(`${baseOrigin}${cleanPath}`);
  if (parcelId) url.searchParams.set('parcel', String(parcelId).toUpperCase());
  const slug = slugifyLandTitle(customName);
  if (slug) url.searchParams.set('slug', slug);
  if (compact) {
    return url.toString();
  }
  const cLat = Number(volume?.centerLat ?? lat);
  const cLng = Number(volume?.centerLng ?? lng);
  if (Number.isFinite(cLat)) url.searchParams.set('lat', String(Number(cLat.toFixed(6))));
  if (Number.isFinite(cLng)) url.searchParams.set('lng', String(Number(cLng.toFixed(6))));
  if (volume) {
    if (Number.isFinite(Number(volume.widthMeters))) {
      url.searchParams.set('w', String(Number(volume.widthMeters)));
    }
    if (Number.isFinite(Number(volume.depthMeters))) {
      url.searchParams.set('d', String(Number(volume.depthMeters)));
    }
    if (Number.isFinite(Number(volume.heightMeters))) {
      url.searchParams.set('h', String(Number(volume.heightMeters)));
    }
    if (Number.isFinite(Number(volume.rotationDeg))) {
      url.searchParams.set('rot', String(Number(volume.rotationDeg)));
    }
  }
  if (customName) url.searchParams.set('name', String(customName).slice(0, 48));
  return url.toString();
}

/**
 * Computes a camera-oriented 3D land footprint from drag start/end GPS coordinates
 * aligned with the map camera's current bearing, anchored at the drag-start corner,
 * and smoothly scaled/capped to LAND_VOLUME_LIMITS (width, depth, and maxFootprintAreaSqM).
 */
export function computeCameraAlignedDraftBox({
  startLat,
  startLng,
  endLat,
  endLng,
  bearingDeg = 0,
  limits = LAND_VOLUME_LIMITS
}) {
  const sLat = Number(startLat);
  const sLng = Number(startLng);
  const eLat = Number(endLat);
  const eLng = Number(endLng);
  const rotationDeg = normalizeRotationDeg(bearingDeg);
  const theta = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(theta);
  const sinR = Math.sin(theta);

  const midLat = (sLat + eLat) / 2;
  const mPerDegLng = metersPerDegLngAtLat(midLat);
  const dEast = (eLng - sLng) * mPerDegLng;
  const dNorth = (eLat - sLat) * METERS_PER_DEG_LAT;

  // Inverse of computeOrientedFootprintLngLat clockwise rotation
  const localX = dEast * cosR - dNorth * sinR;
  const localY = dEast * sinR + dNorth * cosR;
  const signX = localX >= 0 ? 1 : -1;
  const signY = localY >= 0 ? 1 : -1;

  let widthMeters = Math.max(
    limits.minWidthMeters,
    Math.min(limits.maxWidthMeters, Math.abs(localX))
  );
  let depthMeters = Math.max(
    limits.minDepthMeters,
    Math.min(limits.maxDepthMeters, Math.abs(localY))
  );
  let hitLimit =
    Math.abs(localX) >= limits.maxWidthMeters || Math.abs(localY) >= limits.maxDepthMeters;

  if (widthMeters * depthMeters > limits.maxFootprintAreaSqM) {
    const scale = Math.sqrt(limits.maxFootprintAreaSqM / (widthMeters * depthMeters));
    widthMeters = Math.max(limits.minWidthMeters, Math.floor(widthMeters * scale * 10) / 10);
    depthMeters = Math.max(limits.minDepthMeters, Math.floor(depthMeters * scale * 10) / 10);
    while (
      widthMeters * depthMeters > limits.maxFootprintAreaSqM &&
      widthMeters > limits.minWidthMeters
    ) {
      widthMeters = Number((widthMeters - 0.1).toFixed(1));
    }
    hitLimit = true;
  } else {
    widthMeters = Number(widthMeters.toFixed(1));
    depthMeters = Number(depthMeters.toFixed(1));
  }

  // Keep drag start corner pinned while scaling up to the limit
  const halfLocalX = (signX * widthMeters) / 2;
  const halfLocalY = (signY * depthMeters) / 2;
  const centerEastM = halfLocalX * cosR + halfLocalY * sinR;
  const centerNorthM = -halfLocalX * sinR + halfLocalY * cosR;
  const centerLng = Number((sLng + centerEastM / mPerDegLng).toFixed(7));
  const centerLat = Number((sLat + centerNorthM / METERS_PER_DEG_LAT).toFixed(7));

  const heightMeters = limits.defaultHeightMeters;
  const footprintAreaSqM = Number((widthMeters * depthMeters).toFixed(2));
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters,
    depthMeters,
    rotationDeg
  });

  return {
    centerLat,
    centerLng,
    widthMeters,
    depthMeters,
    heightMeters,
    baseAltitudeM: 0,
    rotationDeg,
    footprintAreaSqM,
    hitLimit,
    corners,
    ring
  };
}

/**
 * Computes Stage 1 (Edge Draw) geometry from the user's bottom-left anchor point `A`
 * to the dragged endpoint `B`, clamping edge length cleanly to platform limits.
 */
export function computeEdgeLinePreview({
  startLat,
  startLng,
  endLat,
  endLng,
  limits = LAND_VOLUME_LIMITS
}) {
  const sLat = Number(startLat);
  const sLng = Number(startLng);
  const eLat = Number(endLat);
  const eLng = Number(endLng);
  const midLat = (sLat + eLat) / 2;
  const mPerDegLng = metersPerDegLngAtLat(midLat);
  const dEast = (eLng - sLng) * mPerDegLng;
  const dNorth = (eLat - sLat) * METERS_PER_DEG_LAT;
  const rawLengthMeters = Math.hypot(dEast, dNorth);
  const bearingDeg =
    rawLengthMeters > 1e-6
      ? Number(normalizeRotationDeg((Math.atan2(dEast, dNorth) * 180) / Math.PI).toFixed(1))
      : 0;
  const alphaRad = (bearingDeg * Math.PI) / 180;
  const uEast = Math.sin(alphaRad);
  const uNorth = Math.cos(alphaRad);
  const minEdgeMeters = Math.max(Number(limits.minWidthMeters || 3), Number(limits.minDepthMeters || 3));
  const maxEdgeMeters = Math.min(Number(limits.maxWidthMeters || 200), Number(limits.maxDepthMeters || 200));
  const lengthMeters = Number(
    Math.max(minEdgeMeters, Math.min(maxEdgeMeters, rawLengthMeters)).toFixed(1)
  );
  const hitLimit = rawLengthMeters >= maxEdgeMeters;
  const clampedEndLng = Number((sLng + (uEast * lengthMeters) / mPerDegLng).toFixed(7));
  const clampedEndLat = Number((sLat + (uNorth * lengthMeters) / METERS_PER_DEG_LAT).toFixed(7));

  return {
    startLat: Number(sLat.toFixed(7)),
    startLng: Number(sLng.toFixed(7)),
    endLat: clampedEndLat,
    endLng: clampedEndLng,
    lengthMeters,
    rawLengthMeters: Number(rawLengthMeters.toFixed(1)),
    bearingDeg,
    hitLimit
  };
}

/**
 * Computes Stage 2 (Width Sweep) oriented 3D land footprint from:
 * - Bottom-left corner anchor `A` (`startLat`, `startLng`)
 * - Edge endpoint `B` (`edgeEndLat`, `edgeEndLng`) defining the orientation & first side length
 * - Sweep cursor `C` (`sweepLat`, `sweepLng`) defining the perpendicular width and side to open toward.
 *
 * Point `A` is ALWAYS preserved as the oriented box's SW (bottom-left) corner (`corners[3]`):
 * - Sweeping right (clockwise of A->B): A->B is the left edge (`SW->NW`), `rotationDeg = bearing(A->B)`
 * - Sweeping left/up (counter-clockwise of A->B): A->B is the bottom edge (`SW->SE`), `rotationDeg = bearing(A->B) - 90°`
 */
export function computeEdgeSweptDraftBox({
  startLat,
  startLng,
  edgeEndLat,
  edgeEndLng,
  sweepLat,
  sweepLng,
  defaultSweepSide = 1,
  limits = LAND_VOLUME_LIMITS
}) {
  const edge = computeEdgeLinePreview({
    startLat,
    startLng,
    endLat: edgeEndLat,
    endLng: edgeEndLng,
    limits
  });
  const sLat = edge.startLat;
  const sLng = edge.startLng;
  const cLat = Number.isFinite(Number(sweepLat)) ? Number(sweepLat) : edge.endLat;
  const cLng = Number.isFinite(Number(sweepLng)) ? Number(sweepLng) : edge.endLng;

  const refLat = (sLat + edge.endLat + cLat) / 3;
  const mPerDegLng = metersPerDegLngAtLat(refLat);
  const alphaDeg = edge.bearingDeg;
  const alphaRad = (alphaDeg * Math.PI) / 180;
  // Unit vector perpendicular to the right (90° clockwise) of A -> B
  const rEast = Math.cos(alphaRad);
  const rNorth = -Math.sin(alphaRad);

  const cEast = (cLng - sLng) * mPerDegLng;
  const cNorth = (cLat - sLat) * METERS_PER_DEG_LAT;
  const signedPerp = cEast * rEast + cNorth * rNorth;
  const sweepSide =
    Math.abs(signedPerp) < 0.25 ? (defaultSweepSide >= 0 ? 1 : -1) : signedPerp >= 0 ? 1 : -1;
  const rawSweepMeters = Math.abs(signedPerp);

  const maxArea = Number(limits.maxFootprintAreaSqM || 5000);
  const maxPerpFromArea = Math.floor((maxArea / Math.max(1, edge.lengthMeters)) * 10) / 10;

  let rotationDeg;
  let widthMeters;
  let depthMeters;
  let hitLimit = edge.hitLimit;

  if (sweepSide >= 0) {
    // Sweeping right of A->B: A->B is left side (depth along +Y), sweep is width along +X
    rotationDeg = Number(normalizeRotationDeg(alphaDeg).toFixed(1));
    depthMeters = Number(
      Math.max(limits.minDepthMeters, Math.min(limits.maxDepthMeters, edge.lengthMeters)).toFixed(1)
    );
    const maxW = Math.min(limits.maxWidthMeters, maxPerpFromArea);
    const targetW = rawSweepMeters < 0.25 ? Math.min(maxW, Math.max(limits.minWidthMeters, 6)) : rawSweepMeters;
    widthMeters = Number(Math.max(limits.minWidthMeters, Math.min(maxW, targetW)).toFixed(1));
    if (rawSweepMeters >= maxW) hitLimit = true;
    while (widthMeters * depthMeters > maxArea && widthMeters > limits.minWidthMeters) {
      widthMeters = Number((widthMeters - 0.1).toFixed(1));
      hitLimit = true;
    }
  } else {
    // Sweeping left/up of A->B: A->B is bottom side (width along +X), sweep is depth along +Y
    rotationDeg = Number(normalizeRotationDeg(alphaDeg - 90).toFixed(1));
    widthMeters = Number(
      Math.max(limits.minWidthMeters, Math.min(limits.maxWidthMeters, edge.lengthMeters)).toFixed(1)
    );
    const maxD = Math.min(limits.maxDepthMeters, maxPerpFromArea);
    const targetD = rawSweepMeters < 0.25 ? Math.min(maxD, Math.max(limits.minDepthMeters, 6)) : rawSweepMeters;
    depthMeters = Number(Math.max(limits.minDepthMeters, Math.min(maxD, targetD)).toFixed(1));
    if (rawSweepMeters >= maxD) hitLimit = true;
    while (widthMeters * depthMeters > maxArea && depthMeters > limits.minDepthMeters) {
      depthMeters = Number((depthMeters - 0.1).toFixed(1));
      hitLimit = true;
    }
  }

  // Since A is ALWAYS local SW corner (-width/2, -depth/2), center is ALWAYS (+width/2, +depth/2) in local frame
  const rotRad = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(rotRad);
  const sinR = Math.sin(rotRad);
  const halfW = widthMeters / 2;
  const halfD = depthMeters / 2;
  const centerEastM = halfW * cosR + halfD * sinR;
  const centerNorthM = -halfW * sinR + halfD * cosR;
  const centerLng = Number((sLng + centerEastM / mPerDegLng).toFixed(7));
  const centerLat = Number((sLat + centerNorthM / METERS_PER_DEG_LAT).toFixed(7));

  const heightMeters = limits.defaultHeightMeters;
  const footprintAreaSqM = Number((widthMeters * depthMeters).toFixed(2));
  const { corners, ring } = computeOrientedFootprintLngLat({
    lat: centerLat,
    lng: centerLng,
    widthMeters,
    depthMeters,
    rotationDeg
  });

  return {
    centerLat,
    centerLng,
    widthMeters,
    depthMeters,
    heightMeters,
    baseAltitudeM: 0,
    rotationDeg,
    footprintAreaSqM,
    hitLimit,
    corners,
    ring,
    anchorEdge: {
      startLat: sLat,
      startLng: sLng,
      endLat: edge.endLat,
      endLng: edge.endLng,
      bearingDeg: edge.bearingDeg,
      sweepSide
    }
  };
}

/**
 * Scales a parcel footprint proportionally (preserving aspect ratio) along [0..1]
 * between its minimum legal size and maximum legal footprint (maxWidth/maxDepth/maxFootprintAreaSqM),
 * while clamping heightMeters so 3D volume stays within maxVolumeCubicM.
 */
export function scaleFootprintToLimit({
  widthMeters = LAND_VOLUME_LIMITS.defaultWidthMeters,
  depthMeters = LAND_VOLUME_LIMITS.defaultDepthMeters,
  heightMeters = LAND_VOLUME_LIMITS.defaultHeightMeters,
  ratio = 1,
  limits = LAND_VOLUME_LIMITS
}) {
  const curW = Math.max(limits.minWidthMeters, Number(widthMeters) || limits.defaultWidthMeters);
  const curD = Math.max(limits.minDepthMeters, Number(depthMeters) || limits.defaultDepthMeters);
  const aspect = curW / curD;

  const maxWByArea = Math.sqrt(limits.maxFootprintAreaSqM * aspect);
  const maxW = Math.min(limits.maxWidthMeters, limits.maxDepthMeters * aspect, maxWByArea);
  const minW = Math.min(maxW, Math.max(limits.minWidthMeters, limits.minDepthMeters * aspect));

  const t = Math.max(0, Math.min(1, Number(ratio)));
  let nextW = Math.floor((minW + (maxW - minW) * t) * 10) / 10;
  let nextD = Math.floor((nextW / aspect) * 10) / 10;

  nextW = Math.max(limits.minWidthMeters, Math.min(limits.maxWidthMeters, nextW));
  nextD = Math.max(limits.minDepthMeters, Math.min(limits.maxDepthMeters, nextD));

  while (nextW * nextD > limits.maxFootprintAreaSqM && nextW > limits.minWidthMeters) {
    nextW = Number((nextW - 0.1).toFixed(1));
  }
  while (nextW * nextD > limits.maxFootprintAreaSqM && nextD > limits.minDepthMeters) {
    nextD = Number((nextD - 0.1).toFixed(1));
  }

  const nextArea = Number((nextW * nextD).toFixed(2));
  const curH = Math.max(
    limits.minHeightMeters,
    Math.min(limits.maxHeightMeters, Number(heightMeters) || limits.defaultHeightMeters)
  );
  const maxAllowedH = Math.min(
    limits.maxHeightMeters,
    Math.max(limits.minHeightMeters, Math.floor((limits.maxVolumeCubicM / Math.max(1, nextArea)) * 10) / 10)
  );
  const nextH = Number(Math.min(curH, maxAllowedH).toFixed(1));
  const nextZScale = Number((nextH / limits.defaultHeightMeters).toFixed(3));

  return {
    widthMeters: Number(nextW.toFixed(1)),
    depthMeters: Number(nextD.toFixed(1)),
    heightMeters: nextH,
    zScale: nextZScale,
    footprintAreaSqM: nextArea,
    volumeCubicM: Number((nextArea * nextH).toFixed(2)),
    minWidthForAspect: Number(minW.toFixed(2)),
    maxWidthForAspect: Number(maxW.toFixed(2))
  };
}

/**
 * Computes maximum legal Z height & Z-scale for a given footprint within maxHeightMeters & maxVolumeCubicM.
 */
export function computeMaxHeightForFootprint({
  widthMeters = LAND_VOLUME_LIMITS.defaultWidthMeters,
  depthMeters = LAND_VOLUME_LIMITS.defaultDepthMeters,
  limits = LAND_VOLUME_LIMITS
}) {
  const area = Math.max(1, Number(widthMeters) * Number(depthMeters));
  const maxHeightMeters = Math.min(
    limits.maxHeightMeters,
    Math.max(limits.minHeightMeters, Math.floor((limits.maxVolumeCubicM / area) * 10) / 10)
  );
  const maxZScale = Number((maxHeightMeters / limits.defaultHeightMeters).toFixed(2));
  return {
    heightMeters: Number(maxHeightMeters.toFixed(1)),
    zScale: maxZScale
  };
}

/**
 * Scales an oriented 3D draft box by dragging one of its 4 corners (0=NW, 1=NE, 2=SE, 3=SW),
 * anchoring the opposite corner, preserving rotationDeg, and capping cleanly to platform limits.
 */
export function scaleDraftFromCorner({
  draft,
  cornerIndex = 0,
  pointerLat,
  pointerLng,
  limits = LAND_VOLUME_LIMITS
}) {
  if (!draft) return null;
  const idx = ((Number(cornerIndex) % 4) + 4) % 4;
  const oppIdx = (idx + 2) % 4;
  const rotationDeg = normalizeRotationDeg(draft.rotationDeg || 0);
  const corners =
    Array.isArray(draft.corners) && draft.corners.length >= 4
      ? draft.corners
      : computeOrientedFootprintLngLat({
          lat: draft.centerLat,
          lng: draft.centerLng,
          widthMeters: draft.widthMeters,
          depthMeters: draft.depthMeters,
          rotationDeg
        }).corners;

  const [oppLng, oppLat] = corners[oppIdx];
  const theta = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(theta);
  const sinR = Math.sin(theta);
  const mPerDegLng = metersPerDegLngAtLat(oppLat);

  const dEast = (Number(pointerLng) - oppLng) * mPerDegLng;
  const dNorth = (Number(pointerLat) - oppLat) * METERS_PER_DEG_LAT;
  const localX = dEast * cosR - dNorth * sinR;
  const localY = dEast * sinR + dNorth * cosR;

  // Expected local axis sign of dragged corner relative to opposite anchor corner
  const cornerSigns = [
    [-1, 1], // 0: NW
    [1, 1],  // 1: NE
    [1, -1], // 2: SE
    [-1, -1] // 3: SW
  ];
  const [signX, signY] = cornerSigns[idx];

  let widthMeters = Math.max(
    limits.minWidthMeters,
    Math.min(limits.maxWidthMeters, localX * signX)
  );
  let depthMeters = Math.max(
    limits.minDepthMeters,
    Math.min(limits.maxDepthMeters, localY * signY)
  );

  if (widthMeters * depthMeters > limits.maxFootprintAreaSqM) {
    const scale = Math.sqrt(limits.maxFootprintAreaSqM / (widthMeters * depthMeters));
    widthMeters = Math.max(limits.minWidthMeters, Math.floor(widthMeters * scale * 10) / 10);
    depthMeters = Math.max(limits.minDepthMeters, Math.floor(depthMeters * scale * 10) / 10);
    while (
      widthMeters * depthMeters > limits.maxFootprintAreaSqM &&
      widthMeters > limits.minWidthMeters
    ) {
      widthMeters = Number((widthMeters - 0.1).toFixed(1));
    }
  } else {
    widthMeters = Number(widthMeters.toFixed(1));
    depthMeters = Number(depthMeters.toFixed(1));
  }

  const halfLocalX = (signX * widthMeters) / 2;
  const halfLocalY = (signY * depthMeters) / 2;
  const centerEastM = halfLocalX * cosR + halfLocalY * sinR;
  const centerNorthM = -halfLocalX * sinR + halfLocalY * cosR;
  const centerLng = Number((oppLng + centerEastM / mPerDegLng).toFixed(7));
  const centerLat = Number((oppLat + centerNorthM / METERS_PER_DEG_LAT).toFixed(7));

  const nextArea = Math.max(1, widthMeters * depthMeters);
  const curH = Number(draft.heightMeters || limits.defaultHeightMeters);
  const maxAllowedH = Math.min(
    limits.maxHeightMeters,
    Math.max(limits.minHeightMeters, Math.floor((limits.maxVolumeCubicM / nextArea) * 10) / 10)
  );
  const heightMeters = Number(Math.min(curH, maxAllowedH).toFixed(1));
  const zScale = Number((heightMeters / limits.defaultHeightMeters).toFixed(3));

  return {
    centerLat,
    centerLng,
    widthMeters,
    depthMeters,
    heightMeters,
    zScale,
    rotationDeg
  };
}

/**
 * Stretches or shrinks a single side segment (0=North, 1=East, 2=South, 3=West),
 * anchoring the opposite edge in place and capping to platform footprint & volume limits.
 */
export function resizeDraftFromEdge({
  draft,
  edgeIndex = 0,
  pointerLat,
  pointerLng,
  limits = LAND_VOLUME_LIMITS
}) {
  if (!draft) return null;
  const idx = ((Number(edgeIndex) % 4) + 4) % 4;
  const rotationDeg = normalizeRotationDeg(draft.rotationDeg || 0);
  const corners =
    Array.isArray(draft.corners) && draft.corners.length >= 4
      ? draft.corners
      : computeOrientedFootprintLngLat({
          lat: draft.centerLat,
          lng: draft.centerLng,
          widthMeters: draft.widthMeters,
          depthMeters: draft.depthMeters,
          rotationDeg
        }).corners;

  // Opposite edge midpoint stays fixed
  const cOppA = corners[(idx + 2) % 4];
  const cOppB = corners[(idx + 3) % 4];
  const anchorLng = (cOppA[0] + cOppB[0]) / 2;
  const anchorLat = (cOppA[1] + cOppB[1]) / 2;

  const theta = (rotationDeg * Math.PI) / 180;
  const cosR = Math.cos(theta);
  const sinR = Math.sin(theta);
  const mPerDegLng = metersPerDegLngAtLat(anchorLat);

  const dEast = (Number(pointerLng) - anchorLng) * mPerDegLng;
  const dNorth = (Number(pointerLat) - anchorLat) * METERS_PER_DEG_LAT;
  const localX = dEast * cosR - dNorth * sinR;
  const localY = dEast * sinR + dNorth * cosR;

  let widthMeters = Number(draft.widthMeters || limits.defaultWidthMeters);
  let depthMeters = Number(draft.depthMeters || limits.defaultDepthMeters);
  let halfLocalX = 0;
  let halfLocalY = 0;

  if (idx === 0 || idx === 2) {
    // North (+localY) or South (-localY) edge -> modifies depthMeters only
    const signY = idx === 0 ? 1 : -1;
    const maxDepthForArea = Math.min(
      limits.maxDepthMeters,
      Math.max(
        limits.minDepthMeters,
        Math.floor((limits.maxFootprintAreaSqM / Math.max(1, widthMeters)) * 10) / 10
      )
    );
    depthMeters = Number(
      Math.max(limits.minDepthMeters, Math.min(maxDepthForArea, localY * signY)).toFixed(1)
    );
    halfLocalY = (signY * depthMeters) / 2;
  } else {
    // East (+localX) or West (-localX) edge -> modifies widthMeters only
    const signX = idx === 1 ? 1 : -1;
    const maxWidthForArea = Math.min(
      limits.maxWidthMeters,
      Math.max(
        limits.minWidthMeters,
        Math.floor((limits.maxFootprintAreaSqM / Math.max(1, depthMeters)) * 10) / 10
      )
    );
    widthMeters = Number(
      Math.max(limits.minWidthMeters, Math.min(maxWidthForArea, localX * signX)).toFixed(1)
    );
    halfLocalX = (signX * widthMeters) / 2;
  }

  const centerEastM = halfLocalX * cosR + halfLocalY * sinR;
  const centerNorthM = -halfLocalX * sinR + halfLocalY * cosR;
  const centerLng = Number((anchorLng + centerEastM / mPerDegLng).toFixed(7));
  const centerLat = Number((anchorLat + centerNorthM / METERS_PER_DEG_LAT).toFixed(7));

  const nextArea = Math.max(1, widthMeters * depthMeters);
  const curH = Number(draft.heightMeters || limits.defaultHeightMeters);
  const maxAllowedH = Math.min(
    limits.maxHeightMeters,
    Math.max(limits.minHeightMeters, Math.floor((limits.maxVolumeCubicM / nextArea) * 10) / 10)
  );
  const heightMeters = Number(Math.min(curH, maxAllowedH).toFixed(1));
  const zScale = Number((heightMeters / limits.defaultHeightMeters).toFixed(3));

  return {
    centerLat,
    centerLng,
    widthMeters,
    depthMeters,
    heightMeters,
    zScale,
    rotationDeg
  };
}

/**
 * Validates and normalizes a human-chosen Land title.
 * Disallows blank names, internal GLAND-* codes, overly short/long names, and prohibited terms.
 */
export function validateLandTitle(rawTitle = '') {
  const checked = sanitizeAndValidateText(rawTitle, {
    fieldLabel: 'Land title',
    minLen: 2,
    maxLen: 48,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false,
    blockImpersonation: true
  });
  const normalized = checked.value;

  if (!normalized && checked.category === 'empty') {
    return {
      ok: false,
      normalized: '',
      policyViolation: false,
      error: 'A unique land title is required before minting.'
    };
  }
  if (!checked.ok) {
    let error = checked.error;
    if (checked.category === 'length' && normalized.length < 2) {
      error = 'Land title must be at least 2 characters.';
    } else if (checked.category === 'length' && String(rawTitle || '').trim().length > 48) {
      error = 'Land title must be 48 characters or fewer.';
    }
    return {
      ok: false,
      normalized,
      policyViolation: Boolean(checked.policyViolation),
      error
    };
  }
  if (/^GLAND-[0-9A-Z]{6,10}$/i.test(normalized)) {
    return {
      ok: false,
      normalized,
      policyViolation: false,
      error: 'Choose a memorable land name instead of an internal parcel ID.'
    };
  }
  return {
    ok: true,
    normalized,
    policyViolation: false,
    error: ''
  };
}

const INTERNAL_PARCEL_CODE_RE = /^GLAND-[0-9A-Z]{6,10}$/i;
const PLACEHOLDER_LAND_NAME_RE = /^(?:unnamed|unclaimed|claimed)\s+land$/i;
const GENERIC_LAND_LABEL_RE =
  /^(?:land|virtual\s+land|spray\.?land|this(?:\s+3d)?\s+land|unnamed\s+land|unclaimed\s+land|claimed\s+land)$/i;

/**
 * Returns true if `value` is an internal geohash parcel ID (e.g. `GLAND-9R16561P`).
 */
export function isInternalParcelCode(value = '') {
  return INTERNAL_PARCEL_CODE_RE.test(String(value || '').trim());
}

/**
 * Returns true if `value` is a stale placeholder label such as "Unnamed Land",
 * "Unclaimed Land", or "Claimed Land" that should never be displayed or shared as a Land name.
 */
export function isPlaceholderLandName(value = '') {
  return PLACEHOLDER_LAND_NAME_RE.test(String(value || '').trim());
}

/**
 * Returns true if `value` is a generic fallback label rather than a custom Land name.
 */
export function isGenericLandLabel(value = '') {
  return GENERIC_LAND_LABEL_RE.test(String(value || '').trim());
}

/**
 * Resolves the latest human-friendly name for a Land set by its owner.
 * NEVER returns internal `GLAND-*` codes or placeholder names ("Unnamed/Unclaimed/Claimed Land").
 *
 * Priority:
 *  1) Owner's latest customName / parcelName / custom_name (ignoring internal GLAND-* codes & placeholders)
 *  2) Clean fallback derived from the land's first sculpture title or placeName (for legacy unnamed parcels)
 *  3) Caller's `fallback` / `defaultName`, or `'Land'`
 */
export function resolveLandDisplayName(parcelOrInput = null, fallbackOpts = {}) {
  const candidates = [];
  if (typeof parcelOrInput === 'string') {
    candidates.push(parcelOrInput);
  } else if (parcelOrInput && typeof parcelOrInput === 'object') {
    candidates.push(
      parcelOrInput.customName,
      parcelOrInput.custom_name,
      parcelOrInput.parcelName,
      parcelOrInput.parcelCustomName,
      parcelOrInput.parcel_custom_name,
      parcelOrInput.landName,
      parcelOrInput.displayName,
      parcelOrInput.name
    );
  }

  for (const raw of candidates) {
    const clean = String(raw || '').trim();
    if (clean && !isInternalParcelCode(clean) && !isPlaceholderLandName(clean)) {
      return clean;
    }
  }

  // Fallback for legacy lands that pre-date mandatory titles: derive friendly label without GLAND-*
  const sculptures = Array.isArray(fallbackOpts?.sculptures)
    ? fallbackOpts.sculptures
    : Array.isArray(parcelOrInput?.sculptures)
    ? parcelOrInput.sculptures
    : [];
  const firstSculptureTitle = String(
    fallbackOpts?.sculptureTitle ||
      parcelOrInput?.firstSculptureTitle ||
      sculptures[0]?.title ||
      ''
  ).trim();
  if (
    firstSculptureTitle &&
    !isInternalParcelCode(firstSculptureTitle) &&
    !isPlaceholderLandName(firstSculptureTitle)
  ) {
    const shortTitle =
      firstSculptureTitle.length > 34
        ? `${firstSculptureTitle.slice(0, 33).trimEnd()}…`
        : firstSculptureTitle;
    return `${shortTitle} Land`;
  }

  const rawPlace = String(
    fallbackOpts?.placeName ||
      parcelOrInput?.placeName ||
      parcelOrInput?.place_name ||
      sculptures[0]?.placeName ||
      ''
  ).trim();
  if (rawPlace && !isInternalParcelCode(rawPlace) && !isPlaceholderLandName(rawPlace)) {
    const firstPart = rawPlace.split(',')[0].trim();
    if (firstPart && !isInternalParcelCode(firstPart) && !isPlaceholderLandName(firstPart)) {
      const shortPlace =
        firstPart.length > 34 ? `${firstPart.slice(0, 33).trimEnd()}…` : firstPart;
      return `${shortPlace} Land`;
    }
  }

  const hasExplicitFallback =
    fallbackOpts &&
    (Object.prototype.hasOwnProperty.call(fallbackOpts, 'fallback') ||
      Object.prototype.hasOwnProperty.call(fallbackOpts, 'defaultName'));
  if (hasExplicitFallback) {
    const chosen =
      fallbackOpts.fallback !== undefined ? fallbackOpts.fallback : fallbackOpts.defaultName;
    return String(chosen ?? '');
  }

  return 'Land';
}
