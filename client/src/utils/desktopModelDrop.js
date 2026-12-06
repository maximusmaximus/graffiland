import { LAND_VOLUME_LIMITS, POLICY } from '../../../shared/constants.mjs';
import {
  computeMaxHeightForFootprint,
  footprintsOverlap,
  normalizeRotationDeg,
  scaleFootprintToLimit,
  validateAndNormalizeLandVolume
} from '../../../shared/landVolume.mjs';
import {
  CUSTOM_MODEL_MAX_BYTES,
  inferFormatFromHint,
  inspectCustomModelStats,
  MAX_CUSTOM_MODEL_TEXTURES,
  MAX_CUSTOM_MODEL_TRIANGLES,
  sniffFormatFromBytes,
  SUPPORTED_3D_FORMATS,
  validateModelBytesByFormat
} from '../../../shared/model3d.mjs';
import {
  computeRotatedBoxDimensions,
  DEFAULT_WALL_MARGIN_METERS,
  evaluateModelFitInParcel,
  MAX_ARTWORK_SCALE,
  MIN_ARTWORK_SCALE,
  normalizeBaseDimensions
} from '../../../shared/sculpturePlacement.mjs';
import { sanitizeAndValidateText } from '../../../shared/textGuard.mjs';

export const AUTO_SCALE_MAX_LAND_FRACTION = 0.5;
export const MODEL_FILE_ACCEPT_ATTR = SUPPORTED_3D_FORMATS.map((ext) => `.${ext}`).join(',');
export const SUPPORTED_MODEL_LABELS = SUPPORTED_3D_FORMATS.map((ext) => `.${ext.toUpperCase()}`);

function round4(n) {
  return Math.round(Number(n || 0) * 10000) / 10000;
}

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

export function formatModelBytes(bytes) {
  const n = Math.max(0, Number(bytes) || 0);
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  return `${(n / (1024 * 1024)).toFixed(2)} MB`;
}

export function extractFileExtension(fileName = '') {
  const clean = String(fileName || '').trim().split(/[\\/]/).pop() || '';
  const dot = clean.lastIndexOf('.');
  if (dot <= 0 || dot === clean.length - 1) return '';
  return clean.slice(dot + 1).toLowerCase();
}

export function isSupportedModelExtension(ext = '') {
  return SUPPORTED_3D_FORMATS.includes(String(ext || '').trim().toLowerCase().replace(/^\./, ''));
}

/**
 * Selects the best candidate file from a drag-and-drop FileList / array.
 * Detects split `.gltf` + `.bin` companion drops and reports extra ignored files cleanly.
 */
export function pickDroppedModelFile(fileList) {
  const files = Array.from(fileList || []).filter(Boolean);
  if (files.length === 0) {
    return {
      file: null,
      error: `No file detected. Drop a 3D model (${SUPPORTED_MODEL_LABELS.join(', ')}) onto the map.`,
      notice: ''
    };
  }

  const exts = files.map((f) => extractFileExtension(f.name));
  const supportedIdx = exts.findIndex((ext) => isSupportedModelExtension(ext));
  const hasGltf = exts.includes('gltf');
  const hasBin = exts.includes('bin');

  if (hasGltf && hasBin) {
    return {
      file: files[exts.indexOf('gltf')],
      error:
        'Split .GLTF + .BIN files cannot be uploaded separately. Re-export as a single self-contained .GLB (or embedded .GLTF) and drop it on the map.',
      notice: ''
    };
  }

  if (supportedIdx >= 0) {
    const chosen = files[supportedIdx];
    const extraCount = files.length - 1;
    const hasMtl = exts.includes('mtl');
    const notice =
      extraCount > 0
        ? hasMtl && exts[supportedIdx] === 'obj'
          ? `Loaded "${chosen.name}". Sidecar .MTL textures are ignored — export as .GLB for embedded textures.`
          : `Loaded "${chosen.name}" (1 model staged at a time; ${extraCount} other file${
              extraCount === 1 ? '' : 's'
            } ignored).`
        : '';
    return { file: chosen, error: null, notice };
  }

  // Return first file so byte validator gives a precise unsupported-format message (or sniffs extensionless files)
  return { file: files[0], error: null, notice: '' };
}

/**
 * Generates a clean default artwork title (3–48 chars) from a dropped filename.
 */
export function suggestModelTitleFromFilename(fileName = '', fallbackFormat = 'glb') {
  const base = (String(fileName || '').trim().split(/[\\/]/).pop() || '')
    .replace(/\.[^.]+$/, '')
    .replace(/[_-]+/g, ' ')
    .replace(/https?:\/\/\S+|www\.\S+/gi, ' ')
    .replace(/\s+/g, ' ')
    .trim();

  const candidate = base.slice(0, POLICY.titleMax).trim();
  if (candidate.length >= POLICY.titleMin) {
    const check = sanitizeAndValidateText(candidate, {
      fieldLabel: 'Model title',
      minLen: POLICY.titleMin,
      maxLen: POLICY.titleMax,
      singleLine: true,
      allowEmpty: false,
      allowUrls: false
    });
    if (check.ok) return check.value;
  }

  const fmtTag = String(fallbackFormat || '3D').toUpperCase();
  return `3D ${fmtTag} Model`.slice(0, POLICY.titleMax);
}

/**
 * Checks a parsed artwork title against the exact same server-side text policy.
 */
export function validateDropArtworkTitle(rawTitle = '') {
  return sanitizeAndValidateText(String(rawTitle || ''), {
    fieldLabel: 'Model name',
    minLen: POLICY.titleMin,
    maxLen: POLICY.titleMax,
    singleLine: true,
    allowEmpty: false,
    allowUrls: false
  });
}

/**
 * Checks an optional description (empty is allowed and auto-populated safely on submit).
 */
export function validateDropDescription(rawDesc = '') {
  const trimmed = String(rawDesc || '').trim();
  if (!trimmed) {
    return { ok: true, value: '', error: '' };
  }
  return sanitizeAndValidateText(trimmed, {
    fieldLabel: 'Description',
    minLen: POLICY.descriptionMin,
    maxLen: POLICY.descriptionMax,
    maxWords: POLICY.descriptionMaxWords,
    singleLine: false,
    allowEmpty: false,
    allowUrls: false
  });
}

export function buildDefaultDropDescription(format = 'glb', landName = 'Land') {
  const fmt = String(format || '3d').toUpperCase();
  const cleanLand = String(landName || 'Land').trim().slice(0, 48) || 'Land';
  const raw = `Validated .${fmt} 3D model placed on "${cleanLand}".`;
  return raw.slice(0, POLICY.descriptionMax);
}

function inspectGltfExternalDependencies(bytes) {
  let parsed;
  try {
    parsed = JSON.parse(new TextDecoder('utf-8', { fatal: false }).decode(bytes));
  } catch {
    return { externalBufferUri: '', externalImageCount: 0 };
  }
  const buffers = Array.isArray(parsed?.buffers) ? parsed.buffers : [];
  let externalBufferUri = '';
  for (const buf of buffers) {
    const uri = String(buf?.uri || '').trim();
    if (uri && !uri.startsWith('data:')) {
      externalBufferUri = uri;
      break;
    }
  }
  const images = Array.isArray(parsed?.images) ? parsed.images : [];
  let externalImageCount = 0;
  for (const img of images) {
    const uri = String(img?.uri || '').trim();
    if (uri && !uri.startsWith('data:') && !/^https?:\/\//i.test(uri)) {
      externalImageCount += 1;
    }
  }
  return { externalBufferUri, externalImageCount };
}

/**
 * Runs complete, server-parity validation on raw dropped 3D model bytes.
 * Covers format/extension, magic bytes, 4 MB cap, external glTF `.bin` deps,
 * triangle/texture budgets, non-empty finite bounding box, and scale feasibility.
 */
export function validateDroppedModelFileBytes({
  fileName = '',
  mimeType = '',
  bytes,
  limits = LAND_VOLUME_LIMITS
} = {}) {
  const safeName = String(fileName || 'model').trim();
  const maxMb = Math.round(CUSTOM_MODEL_MAX_BYTES / (1024 * 1024));
  const ext = extractFileExtension(safeName);

  if (!(bytes instanceof Uint8Array) || bytes.length === 0) {
    return {
      ok: false,
      code: 'empty_file',
      error: `"${safeName}" is empty (0 bytes). Drop a valid 3D model (${SUPPORTED_MODEL_LABELS.join(', ')}).`,
      warnings: []
    };
  }

  if (bytes.length > CUSTOM_MODEL_MAX_BYTES) {
    return {
      ok: false,
      code: 'file_too_large',
      error: `"${safeName}" is ${formatModelBytes(bytes.length)} — maximum supported size is ${maxMb} MB. Compress or decimate the model (Draco/Meshopt .GLB recommended) and try again.`,
      warnings: []
    };
  }

  // Reject clearly unsupported file extensions right away with a friendly hint
  if (ext && !isSupportedModelExtension(ext)) {
    const extraHint =
      ext === 'fbx' || ext === 'blend' || ext === 'usdz' || ext === 'dae' || ext === '3mf'
        ? ` Convert it to .GLB in Blender or your 3D tool first.`
        : ext === 'bin' || ext === 'mtl'
          ? ` Export a single self-contained .GLB instead of sidecar .${ext.toUpperCase()} files.`
          : '';
    return {
      ok: false,
      code: 'unsupported_format',
      error: `Unsupported file type (.${ext.toUpperCase()}). Supported 3D formats: ${SUPPORTED_MODEL_LABELS.join(', ')}.${extraHint}`,
      warnings: []
    };
  }

  const hinted = inferFormatFromHint('', safeName, mimeType);
  const sniffed = sniffFormatFromBytes(bytes);
  const format = hinted || sniffed;

  if (!format || !SUPPORTED_3D_FORMATS.includes(format)) {
    return {
      ok: false,
      code: 'unsupported_format',
      error: `Could not recognize "${safeName}" as a 3D model. Supported formats: ${SUPPORTED_MODEL_LABELS.join(', ')}.`,
      warnings: []
    };
  }

  const formatErr = validateModelBytesByFormat(format, bytes);
  if (formatErr) {
    if (sniffed && hinted && sniffed !== hinted) {
      return {
        ok: false,
        code: 'format_mismatch',
        error: `"${safeName}" has a .${hinted.toUpperCase()} extension, but its binary contents look like .${sniffed.toUpperCase()}. Rename or re-export it cleanly and try again.`,
        warnings: []
      };
    }
    return {
      ok: false,
      code: 'invalid_format_bytes',
      error: `Invalid .${format.toUpperCase()} file ("${safeName}"): ${formatErr}`,
      warnings: []
    };
  }

  const warnings = [];
  if (format === 'gltf') {
    const deps = inspectGltfExternalDependencies(bytes);
    if (deps.externalBufferUri) {
      return {
        ok: false,
        code: 'external_gltf_buffer',
        error: `"${safeName}" references an external binary file ("${deps.externalBufferUri}"). Export as a single self-contained .GLB or embedded .GLTF so all geometry uploads together.`,
        warnings: []
      };
    }
    if (deps.externalImageCount > 0) {
      warnings.push(
        `References ${deps.externalImageCount} external texture file${
          deps.externalImageCount === 1 ? '' : 's'
        } — embed textures in .GLB for full color fidelity.`
      );
    }
  }

  const inspected = inspectCustomModelStats(format, bytes);
  if (inspected.error) {
    return {
      ok: false,
      code:
        inspected.stats?.triangleCount > MAX_CUSTOM_MODEL_TRIANGLES
          ? 'triangle_budget_exceeded'
          : inspected.stats?.textureCount > MAX_CUSTOM_MODEL_TEXTURES
            ? 'texture_budget_exceeded'
            : 'stats_error',
      error: inspected.error,
      warnings
    };
  }

  const bbox = normalizeBaseDimensions(inspected.stats?.bbox);
  if (!bbox || !(bbox.width > 0 && bbox.height > 0 && bbox.depth > 0)) {
    return {
      ok: false,
      code: 'missing_bbox',
      error: `Could not measure 3D bounding box for "${safeName}". Ensure the model contains valid non-empty mesh vertices and POSITION bounds (min/max) so boundary fit can be verified.`,
      warnings
    };
  }

  // Ensure the model can fit inside the maximum possible land volume at MIN_ARTWORK_SCALE
  const effLimits = { ...LAND_VOLUME_LIMITS, ...(limits || {}) };
  const minW = bbox.width * MIN_ARTWORK_SCALE;
  const minD = bbox.depth * MIN_ARTWORK_SCALE;
  const minH = bbox.height * MIN_ARTWORK_SCALE;
  const maxLegalSpan = Math.max(effLimits.maxWidthMeters, effLimits.maxDepthMeters);
  if (
    minW > maxLegalSpan - DEFAULT_WALL_MARGIN_METERS * 2 ||
    minD > maxLegalSpan - DEFAULT_WALL_MARGIN_METERS * 2 ||
    minH > effLimits.maxHeightMeters - DEFAULT_WALL_MARGIN_METERS ||
    minW * minD > effLimits.maxFootprintAreaSqM
  ) {
    return {
      ok: false,
      code: 'native_scale_too_large',
      error: `"${safeName}" is too large (${Math.round(bbox.width)}×${Math.round(bbox.depth)}×${Math.round(bbox.height)}m native) to fit in a land even at minimum ${MIN_ARTWORK_SCALE}× scale. Re-export in meters and try again.`,
      warnings
    };
  }

  return {
    ok: true,
    code: 'valid',
    error: null,
    warnings,
    format,
    fileName: safeName,
    byteLength: bytes.length,
    stats: {
      ...inspected.stats,
      bbox
    },
    bbox,
    suggestedTitle: suggestModelTitleFromFilename(safeName, format)
  };
}

/**
 * Computes the maximum legal square land dimensions allowed under `limits`.
 * Default SPRAY.LAND caps (5,000 m² footprint, 500,000 m³ volume) -> 70m × 70m × 102m.
 */
export function computeMaxSquareLandDimensions(limits = LAND_VOLUME_LIMITS) {
  const eff = { ...LAND_VOLUME_LIMITS, ...(limits || {}) };
  const maxSq = scaleFootprintToLimit({
    widthMeters: 1,
    depthMeters: 1,
    heightMeters: eff.defaultHeightMeters,
    ratio: 1,
    limits: eff
  });
  const widthMeters = Math.max(eff.minWidthMeters, Math.floor(maxSq.widthMeters));
  const depthMeters = Math.max(eff.minDepthMeters, Math.floor(maxSq.depthMeters));
  const maxH = computeMaxHeightForFootprint({ widthMeters, depthMeters, limits: eff });
  const heightMeters = Math.max(eff.minHeightMeters, Math.floor(maxH.heightMeters));
  return {
    widthMeters,
    depthMeters,
    heightMeters,
    zScale: Number((heightMeters / eff.defaultHeightMeters).toFixed(2)),
    footprintAreaSqM: widthMeters * depthMeters,
    volumeCubicM: widthMeters * depthMeters * heightMeters
  };
}

/**
 * Computes a uniform model scale so the model's largest axis (under current rotation/tilt)
 * occupies `fraction` (default 0.50 = 50%) of the target land box dimensions,
 * clamped strictly to [MIN_ARTWORK_SCALE, MAX_ARTWORK_SCALE].
 */
export function computeAutoScaleToLandFraction({
  bbox,
  parcelVolume,
  yaw = 0,
  pitch = 0,
  roll = 0,
  fraction = AUTO_SCALE_MAX_LAND_FRACTION,
  wallMargin = DEFAULT_WALL_MARGIN_METERS
} = {}) {
  const dims = normalizeBaseDimensions(bbox);
  if (!dims || !parcelVolume) {
    return {
      scale: 1,
      rawScale: 1,
      clampedToMax: false,
      clampedToMin: false,
      scaledDimensions: { widthMeters: 1, depthMeters: 1, heightMeters: 1 },
      fillPct: 0
    };
  }

  const frac = Math.max(0.05, Math.min(0.99, Number(fraction) || AUTO_SCALE_MAX_LAND_FRACTION));
  const unitRot = computeRotatedBoxDimensions({
    width: dims.width,
    height: dims.height,
    depth: dims.depth,
    yaw,
    pitch,
    roll,
    scale: 1
  });

  const availW = Math.max(0.2, Number(parcelVolume.widthMeters || 14) - wallMargin * 2);
  const availD = Math.max(0.2, Number(parcelVolume.depthMeters || 14) - wallMargin * 2);
  const availH = Math.max(0.2, Number(parcelVolume.heightMeters || 18) - wallMargin);

  const ratioW = (availW * frac) / Math.max(0.0001, unitRot.effW);
  const ratioD = (availD * frac) / Math.max(0.0001, unitRot.effD);
  const ratioH = (availH * frac) / Math.max(0.0001, unitRot.effH);
  const rawScale = Math.min(ratioW, ratioD, ratioH);

  let scale = rawScale;
  let clampedToMax = false;
  let clampedToMin = false;
  if (scale > MAX_ARTWORK_SCALE) {
    scale = MAX_ARTWORK_SCALE;
    clampedToMax = true;
  } else if (scale < MIN_ARTWORK_SCALE) {
    scale = MIN_ARTWORK_SCALE;
    clampedToMin = true;
  }
  scale = round4(scale);

  const scaledW = round2(unitRot.effW * scale);
  const scaledD = round2(unitRot.effD * scale);
  const scaledH = round2(unitRot.effH * scale);
  const fillPct = Math.round(
    Math.max(scaledW / availW, scaledD / availD, scaledH / availH) * 100
  );

  return {
    scale,
    rawScale: round4(rawScale),
    clampedToMax,
    clampedToMin,
    scaledDimensions: {
      widthMeters: scaledW,
      depthMeters: scaledD,
      heightMeters: scaledH
    },
    fillPct
  };
}

/**
 * Creates the initial draft land + 50%-of-max-land model transform when a user drops a model on the map.
 * - Starts from the maximum legal square land envelope (`computeMaxSquareLandDimensions`).
 * - Auto-scales the model to 50% of the max land size (clamped to legal 0.001x–60x bounds).
 * - Sets draft land height comfortably to 2× scaled model height (between defaultHeight and maxLandHeight)
 *   so short/wide models don't get an awkwardly tall empty tower while tall models still sit at 50% of max height.
 */
export function computeInitialDropLandAndModel({
  bbox,
  centerLat,
  centerLng,
  rotationDeg = 0,
  limits = LAND_VOLUME_LIMITS,
  existingVolumes = []
} = {}) {
  const eff = { ...LAND_VOLUME_LIMITS, ...(limits || {}) };
  const maxLand = computeMaxSquareLandDimensions(eff);
  const scaleResult = computeAutoScaleToLandFraction({
    bbox,
    parcelVolume: maxLand,
    fraction: AUTO_SCALE_MAX_LAND_FRACTION
  });

  const targetHeight = Math.min(
    maxLand.heightMeters,
    Math.max(
      eff.defaultHeightMeters,
      Math.ceil(scaleResult.scaledDimensions.heightMeters / AUTO_SCALE_MAX_LAND_FRACTION)
    )
  );
  const rot = normalizeRotationDeg(rotationDeg);
  const draftLand = {
    centerLat: Number(centerLat),
    centerLng: Number(centerLng),
    widthMeters: maxLand.widthMeters,
    depthMeters: maxLand.depthMeters,
    heightMeters: targetHeight,
    zScale: Number((targetHeight / eff.defaultHeightMeters).toFixed(3)),
    rotationDeg: rot
  };

  // Validate fit inside draftLand and guard against rounding edge pushing over wall margin
  let finalScale = scaleResult.scale;
  let fit = evaluateModelFitInParcel({
    parcelVolume: draftLand,
    bbox,
    modelScale: finalScale,
    anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 }
  });
  if (!fit.fits && fit.maxSafeScale >= MIN_ARTWORK_SCALE) {
    finalScale = round4(Math.max(MIN_ARTWORK_SCALE, fit.maxSafeScale * 0.98));
    fit = evaluateModelFitInParcel({
      parcelVolume: draftLand,
      bbox,
      modelScale: finalScale,
      anchorOffset: { dx: 0, dy: 0, dz: 0, yaw: 0, pitch: 0, roll: 0 }
    });
  }

  const normalizedProbe = validateAndNormalizeLandVolume({
    lat: draftLand.centerLat,
    lng: draftLand.centerLng,
    widthMeters: draftLand.widthMeters,
    depthMeters: draftLand.depthMeters,
    heightMeters: draftLand.heightMeters,
    rotationDeg: draftLand.rotationDeg,
    limits: eff
  });

  const hasOverlap =
    Boolean(normalizedProbe.volume) &&
    (existingVolumes || []).some(
      (tv) => tv && footprintsOverlap(normalizedProbe.volume, tv)
    );

  return {
    maxLand,
    draftLand,
    modelTransform: {
      scale: finalScale,
      dx: 0,
      dy: 0,
      dz: 0,
      yaw: 0,
      pitch: 0,
      roll: 0
    },
    scaleInfo: {
      ...scaleResult,
      scale: finalScale
    },
    fit,
    hasOverlap
  };
}

/**
 * Finds the nearest non-overlapping (lat, lng) around the dropped spot using concentric rings.
 */
export function findNearestOpenLandSpot({
  centerLat,
  centerLng,
  widthMeters,
  depthMeters,
  heightMeters,
  rotationDeg = 0,
  existingVolumes = [],
  limits = LAND_VOLUME_LIMITS
} = {}) {
  const lat0 = Number(centerLat);
  const lng0 = Number(centerLng);
  if (!Number.isFinite(lat0) || !Number.isFinite(lng0)) return null;
  const span = Math.max(12, Number(widthMeters || 14), Number(depthMeters || 14));
  const mPerDegLat = 111320;
  const mPerDegLng = 111320 * Math.max(0.08, Math.cos((lat0 * Math.PI) / 180));
  const taken = (existingVolumes || []).filter(Boolean);

  for (let ring = 0; ring <= 8; ring += 1) {
    const distM = ring === 0 ? 0 : Math.round(span * 0.55 * ring + 6);
    const steps = ring === 0 ? 1 : 12;
    for (let i = 0; i < steps; i += 1) {
      const ang = (i / steps) * Math.PI * 2;
      const candLat = lat0 + (Math.sin(ang) * distM) / mPerDegLat;
      const candLng = lng0 + (Math.cos(ang) * distM) / mPerDegLng;
      const res = validateAndNormalizeLandVolume({
        lat: candLat,
        lng: candLng,
        widthMeters,
        depthMeters,
        heightMeters,
        rotationDeg,
        limits
      });
      if (res.ok && res.volume && !taken.some((tv) => footprintsOverlap(res.volume, tv))) {
        return {
          centerLat: Number(candLat.toFixed(7)),
          centerLng: Number(candLng.toFixed(7)),
          distanceMeters: distM
        };
      }
    }
  }
  return null;
}

/**
 * Shrinks a land box around its exact center until it clears all existing parcels (if possible).
 */
export function computeShrunkLandToClearOverlaps({
  centerLat,
  centerLng,
  widthMeters,
  depthMeters,
  heightMeters,
  rotationDeg = 0,
  existingVolumes = [],
  limits = LAND_VOLUME_LIMITS
} = {}) {
  const eff = { ...LAND_VOLUME_LIMITS, ...(limits || {}) };
  const taken = (existingVolumes || []).filter(Boolean);
  const w0 = Math.max(eff.minWidthMeters, Number(widthMeters || eff.defaultWidthMeters));
  const d0 = Math.max(eff.minDepthMeters, Number(depthMeters || eff.defaultDepthMeters));
  const minRatio = Math.max(eff.minWidthMeters / w0, eff.minDepthMeters / d0);
  if (minRatio > 1) return null;

  const isFree = (ratio) => {
    const w = Math.max(eff.minWidthMeters, Math.floor(w0 * ratio));
    const d = Math.max(eff.minDepthMeters, Math.floor(d0 * ratio));
    const res = validateAndNormalizeLandVolume({
      lat: centerLat,
      lng: centerLng,
      widthMeters: w,
      depthMeters: d,
      heightMeters,
      rotationDeg,
      limits: eff
    });
    if (!res.ok || !res.volume) return null;
    if (taken.some((tv) => footprintsOverlap(res.volume, tv))) return null;
    return { widthMeters: w, depthMeters: d };
  };

  if (!isFree(minRatio)) return null;
  let lo = minRatio;
  let hi = 1;
  let best = isFree(minRatio);
  for (let i = 0; i < 12; i += 1) {
    const mid = (lo + hi) / 2;
    const hit = isFree(mid);
    if (hit) {
      best = hit;
      lo = mid;
    } else {
      hi = mid;
    }
  }
  if (!best) return null;
  const maxH = computeMaxHeightForFootprint({
    widthMeters: best.widthMeters,
    depthMeters: best.depthMeters,
    limits: eff
  });
  const nextH = Math.min(maxH.heightMeters, Math.max(eff.minHeightMeters, Number(heightMeters || eff.defaultHeightMeters)));
  return {
    widthMeters: best.widthMeters,
    depthMeters: best.depthMeters,
    heightMeters: nextH,
    zScale: Number((nextH / eff.defaultHeightMeters).toFixed(3))
  };
}

/**
 * Wraps the land volume snugly around the currently scaled model (default 2× padding -> 50% fill).
 */
export function computeTightLandForModel({
  bbox,
  modelTransform,
  paddingMultiplier = 2,
  limits = LAND_VOLUME_LIMITS
} = {}) {
  const eff = { ...LAND_VOLUME_LIMITS, ...(limits || {}) };
  const dims = normalizeBaseDimensions(bbox);
  if (!dims) return null;
  const t = modelTransform || {};
  const rot = computeRotatedBoxDimensions({
    width: dims.width,
    height: dims.height,
    depth: dims.depth,
    yaw: Number(t.yaw || 0),
    pitch: Number(t.pitch || 0),
    roll: Number(t.roll || 0),
    scale: Number(t.scale || 1)
  });
  const pad = Math.max(1.15, Number(paddingMultiplier) || 2);
  let widthMeters = Math.min(
    eff.maxWidthMeters,
    Math.max(eff.minWidthMeters, Math.ceil(rot.effW * pad))
  );
  let depthMeters = Math.min(
    eff.maxDepthMeters,
    Math.max(eff.minDepthMeters, Math.ceil(rot.effD * pad))
  );
  if (widthMeters * depthMeters > eff.maxFootprintAreaSqM) {
    const fitted = scaleFootprintToLimit({
      widthMeters,
      depthMeters,
      heightMeters: eff.defaultHeightMeters,
      ratio: 1,
      limits: eff
    });
    widthMeters = Math.max(eff.minWidthMeters, Math.floor(fitted.widthMeters));
    depthMeters = Math.max(eff.minDepthMeters, Math.floor(fitted.depthMeters));
  }
  const maxH = computeMaxHeightForFootprint({ widthMeters, depthMeters, limits: eff });
  const reqH = Math.ceil((rot.effH + Math.max(0, Number(t.dy || 0))) * Math.min(pad, 1.5) + 1);
  const heightMeters = Math.min(
    Math.floor(maxH.heightMeters),
    Math.max(eff.minHeightMeters, reqH)
  );
  return {
    widthMeters,
    depthMeters,
    heightMeters,
    zScale: Number((heightMeters / eff.defaultHeightMeters).toFixed(3))
  };
}

/**
 * Builds the synthetic sculpture record rendered inside MapView3D's Three.js custom layer
 * so the dropped model appears live inside the draft land boundary at 60 FPS.
 */
export function buildDraftModelPreviewSculpture({ draft, stagedModel, fitsBoundary = true } = {}) {
  if (!draft || !stagedModel || !stagedModel.inlineBase64) return null;
  const t = stagedModel.transform || {};
  const scale = Math.max(MIN_ARTWORK_SCALE, Math.min(MAX_ARTWORK_SCALE, Number(t.scale || 1)));
  const dx = Number(t.dx || 0);
  const dy = Math.max(0, Number(t.dy || 0));
  const dz = Number(t.dz || 0);
  const yaw = Number(t.yaw || 0);
  const pitch = Number(t.pitch || 0);
  const roll = Number(t.roll || 0);
  const centerLat = Number(draft.centerLat ?? draft.lat);
  const centerLng = Number(draft.centerLng ?? draft.lng);
  if (!Number.isFinite(centerLat) || !Number.isFinite(centerLng)) return null;

  return {
    id: `draft-model-preview:${stagedModel.id || draft.id}`,
    title: stagedModel.modelTitle?.trim() || stagedModel.suggestedTitle || stagedModel.fileName || 'Dropped 3D Model',
    parcelId: draft.id,
    parcelName: draft.customName?.trim() || 'Draft Land',
    landDisplayName: draft.customName?.trim() || 'Draft Land',
    lat: centerLat,
    lng: centerLng,
    altitude: 0,
    modelType: 'custom-3d',
    isPendingPreview: true,
    isDraftModelPreview: true,
    fitsBoundary: Boolean(fitsBoundary),
    draftId: draft.id,
    draftParcelVolume: {
      centerLat,
      centerLng,
      widthMeters: Number(draft.widthMeters || LAND_VOLUME_LIMITS.defaultWidthMeters),
      depthMeters: Number(draft.depthMeters || LAND_VOLUME_LIMITS.defaultDepthMeters),
      heightMeters: Number(draft.heightMeters || LAND_VOLUME_LIMITS.defaultHeightMeters),
      rotationDeg: Number(draft.rotationDeg || 0),
      baseAltitudeM: 0
    },
    customModel: {
      format: stagedModel.format,
      inlineBase64: stagedModel.inlineBase64,
      assetKey: stagedModel.assetKey || stagedModel.id || '',
      scale,
      rotationY: 0
    },
    anchorOffset: {
      dx,
      dy,
      dz,
      yaw,
      pitch,
      roll,
      scale
    },
    meshStats: {
      ...(stagedModel.stats || {}),
      bbox: stagedModel.bbox || stagedModel.stats?.bbox || null,
      transformScale: scale,
      transformPitch: pitch,
      transformRoll: roll
    }
  };
}
