/**
 * Pure Spatial Checkpoint Course Preset Generators (Ring, Spiral, Serpentine Grid)
 * and Bulk Importers / Exporters (CSV, TSV, GeoJSON FeatureCollection / LineString / Point, JSON).
 *
 * Reuses exact rotated parcel-local coordinate transforms from `shared/checkpointGeometry.mjs`.
 */
import {
  CHECKPOINT_SHAPES,
  checkpointLocalToWorldLatLng,
  geoToParcelLocalPoint,
  normalizeYawDeg
} from '../../../shared/checkpointGeometry.mjs';

export const PRESET_PALETTE = Object.freeze([
  '#00f0ff',
  '#10b981',
  '#a78bfa',
  '#f472b6',
  '#f59e0b',
  '#38bdf8'
]);

export const MAX_BULK_GENERATE_COUNT = 1000;
export const MAX_BULK_IMPORT_COUNT = 2500;

const HEX_COLOR_RE = /^#[0-9a-f]{6}$/i;

function round2(n) {
  return Math.round(Number(n || 0) * 100) / 100;
}

function clampToParcel(val, min, max) {
  const n = Number(val);
  if (!Number.isFinite(n)) return { value: 0, clamped: true };
  if (n < min) return { value: round2(min), clamped: true };
  if (n > max) return { value: round2(max), clamped: true };
  return { value: round2(n), clamped: false };
}

function parseBoolFlag(raw, fallback = false) {
  if (raw === undefined || raw === null || raw === '') return fallback;
  if (typeof raw === 'boolean') return raw;
  const s = String(raw).trim().toLowerCase();
  if (s === '1' || s === 'true' || s === 'yes' || s === 'y' || s === 'on') return true;
  if (s === '0' || s === 'false' || s === 'no' || s === 'n' || s === 'off') return false;
  return fallback;
}

/**
 * Generates an ordered batch of checkpoints inside `parcelVolume` using `'ring'`, `'spiral'`, or `'grid'`.
 *
 * @param {'ring' | 'spiral' | 'grid'} kind
 * @param {{
 *   count?: number,
 *   parcelVolume?: { widthMeters?: number, depthMeters?: number, heightMeters?: number },
 *   startIndex?: number,
 *   shape?: string,
 *   radiusM?: number,
 *   widthM?: number,
 *   depthM?: number,
 *   heightM?: number,
 *   dy?: number,
 *   oneWay?: boolean,
 *   dwellMs?: number,
 *   requireAltitudeMatch?: boolean
 * }} [opts]
 */
export function generatePresetCheckpoints(
  kind = 'ring',
  {
    count = 8,
    parcelVolume = { widthMeters: 14, depthMeters: 14, heightMeters: 18 },
    startIndex = 0,
    shape = 'cylinder',
    radiusM = 1.4,
    widthM = 2.2,
    depthM = 1.8,
    heightM = 3.0,
    dy = 0,
    oneWay = false,
    dwellMs = 0,
    requireAltitudeMatch = false
  } = {}
) {
  const mode = ['square', 'ring', 'spiral', 'grid'].includes(String(kind || '').toLowerCase())
    ? String(kind).toLowerCase()
    : 'ring';
  const cleanShape = CHECKPOINT_SHAPES.includes(String(shape || '').toLowerCase())
    ? String(shape).toLowerCase()
    : 'cylinder';
  const n = mode === 'square' ? 4 : Math.max(2, Math.min(MAX_BULK_GENERATE_COUNT, Math.floor(Number(count || 8))));
  const halfW = Math.max(1, Number(parcelVolume?.widthMeters || 14) / 2);
  const halfD = Math.max(1, Number(parcelVolume?.depthMeters || 14) / 2);
  const maxH = Math.max(1, Number(parcelVolume?.heightMeters || 18));
  const safeMarginX = Math.min(halfW * 0.22, 1.5);
  const safeMarginZ = Math.min(halfD * 0.22, 1.5);
  const spanX = Math.max(0.5, halfW - safeMarginX);
  const spanZ = Math.max(0.5, halfD - safeMarginZ);
  const safeRadius = round2(Math.max(0.5, Math.min(Number(radiusM || 1.4), Math.min(halfW, halfD) * 0.45)));
  const safeWidth = round2(Math.max(0.5, Math.min(120, Number(widthM || 2.2))));
  const safeDepth = cleanShape === 'gate_plane' ? 0.5 : round2(Math.max(0.2, Math.min(120, Number(depthM || 1.8))));
  const safeHeight = round2(Math.max(0.5, Math.min(maxH, Number(heightM || 3.0))));
  const baseDy = cleanShape === 'sphere' ? Math.max(0.6, Math.min(maxH - 0.5, Number(dy || 1.6))) : Math.max(0, Math.min(maxH - 0.5, Number(dy || 0)));
  const out = [];

  if (mode === 'square') {
    const corners = [
      { label: 'NW Corner', dx: -spanX, dz: -spanZ, yawDeg: 90 },
      { label: 'NE Corner', dx: spanX, dz: -spanZ, yawDeg: 0 },
      { label: 'SE Corner', dx: spanX, dz: spanZ, yawDeg: -90 },
      { label: 'SW Corner', dx: -spanX, dz: spanZ, yawDeg: 180 }
    ];
    for (let i = 0; i < corners.length; i += 1) {
      const c = corners[i];
      out.push({
        sortOrder: startIndex + i,
        label: c.label,
        shape: cleanShape,
        dx: round2(c.dx),
        dy: round2(baseDy),
        dz: round2(c.dz),
        radiusM: safeRadius,
        widthM: safeWidth,
        depthM: safeDepth,
        heightM: safeHeight,
        yawDeg: c.yawDeg,
        oneWay: cleanShape === 'gate_plane' ? Boolean(oneWay) : false,
        dwellMs: Math.max(0, Math.floor(Number(dwellMs || 0))),
        requireAltitudeMatch: cleanShape === 'sphere' ? true : Boolean(requireAltitudeMatch),
        color: PRESET_PALETTE[(startIndex + i) % PRESET_PALETTE.length]
      });
    }
    return out;
  }

  if (mode === 'ring') {
    for (let i = 0; i < n; i += 1) {
      const ang = (i / n) * Math.PI * 2 - Math.PI / 2;
      const dx = round2(Math.cos(ang) * spanX);
      const dz = round2(Math.sin(ang) * spanZ);
      // Forward tangent direction (+lz after yaw rotation)
      const tx = -Math.sin(ang) * spanX;
      const tz = Math.cos(ang) * spanZ;
      const yawDeg = normalizeYawDeg((Math.atan2(tx, tz) * 180) / Math.PI);
      out.push({
        sortOrder: startIndex + i,
        label: `Ring Gate ${startIndex + i + 1}`,
        shape: cleanShape,
        dx,
        dy: round2(baseDy),
        dz,
        radiusM: safeRadius,
        widthM: safeWidth,
        depthM: safeDepth,
        heightM: safeHeight,
        yawDeg,
        oneWay: cleanShape === 'gate_plane' ? Boolean(oneWay) : false,
        dwellMs: Math.max(0, Math.floor(Number(dwellMs || 0))),
        requireAltitudeMatch: cleanShape === 'sphere' ? true : Boolean(requireAltitudeMatch),
        color: PRESET_PALETTE[(startIndex + i) % PRESET_PALETTE.length]
      });
    }
    return out;
  }

  if (mode === 'spiral') {
    const turns = Math.max(1.5, Math.min(8, Math.sqrt(n) * 0.65));
    const peakElev = Math.min(4.8, maxH * 0.55);
    for (let i = 0; i < n; i += 1) {
      const u = n === 1 ? 0 : i / (n - 1);
      const rFrac = 0.14 + 0.86 * u;
      const ang = u * turns * Math.PI * 2 - Math.PI / 2;
      const dx = round2(Math.cos(ang) * spanX * rFrac);
      const dz = round2(Math.sin(ang) * spanZ * rFrac);
      const nextU = Math.min(1, u + 0.02);
      const nextR = 0.14 + 0.86 * nextU;
      const nextAng = nextU * turns * Math.PI * 2 - Math.PI / 2;
      const tx = Math.cos(nextAng) * spanX * nextR - dx;
      const tz = Math.sin(nextAng) * spanZ * nextR - dz;
      const yawDeg = tx !== 0 || tz !== 0 ? normalizeYawDeg((Math.atan2(tx, tz) * 180) / Math.PI) : 0;
      const elev =
        cleanShape === 'sphere'
          ? round2(Math.max(0.6, Math.min(maxH - 0.5, 0.7 + (peakElev - 0.7) * Math.sin(u * Math.PI))))
          : round2(baseDy);
      out.push({
        sortOrder: startIndex + i,
        label: `Spiral ${startIndex + i + 1}`,
        shape: cleanShape,
        dx,
        dy: elev,
        dz,
        radiusM: safeRadius,
        widthM: safeWidth,
        depthM: safeDepth,
        heightM: safeHeight,
        yawDeg,
        oneWay: cleanShape === 'gate_plane' ? Boolean(oneWay) : false,
        dwellMs: Math.max(0, Math.floor(Number(dwellMs || 0))),
        requireAltitudeMatch: cleanShape === 'sphere' ? true : Boolean(requireAltitudeMatch),
        color: PRESET_PALETTE[(startIndex + i) % PRESET_PALETTE.length]
      });
    }
    return out;
  }

  // Serpentine (boustrophedon) grid so consecutive gates walk smoothly row-by-row
  const aspect = spanX / Math.max(0.5, spanZ);
  const cols = Math.max(1, Math.round(Math.sqrt(n * aspect)));
  const rows = Math.max(1, Math.ceil(n / cols));
  for (let i = 0; i < n; i += 1) {
    const r = Math.floor(i / cols);
    const rawCol = i % cols;
    const c = r % 2 === 1 ? cols - 1 - rawCol : rawCol;
    const uX = cols === 1 ? 0 : (c / (cols - 1)) * 2 - 1;
    const uZ = rows === 1 ? 0 : (r / (rows - 1)) * 2 - 1;
    const dx = round2(uX * spanX);
    const dz = round2(uZ * spanZ);
    const yawDeg = r % 2 === 1 ? -90 : 90;
    out.push({
      sortOrder: startIndex + i,
      label: `Grid R${r + 1}C${c + 1}`,
      shape: cleanShape,
      dx,
      dy: round2(baseDy),
      dz,
      radiusM: safeRadius,
      widthM: safeWidth,
      depthM: safeDepth,
      heightM: safeHeight,
      yawDeg,
      oneWay: cleanShape === 'gate_plane' ? Boolean(oneWay) : false,
      dwellMs: Math.max(0, Math.floor(Number(dwellMs || 0))),
      requireAltitudeMatch: cleanShape === 'sphere' ? true : Boolean(requireAltitudeMatch),
      color: PRESET_PALETTE[(startIndex + i) % PRESET_PALETTE.length]
    });
  }
  return out;
}

/**
 * Splits a single CSV or TSV row respecting quoted strings and escaped double quotes (`""`).
 * @param {string} line
 * @param {string} delimiter
 * @returns {string[]}
 */
function splitDelimitedLine(line, delimiter) {
  const cells = [];
  let cur = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        cur += '"';
        i += 1;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === delimiter && !inQuotes) {
      cells.push(cur.trim());
      cur = '';
    } else {
      cur += ch;
    }
  }
  cells.push(cur.trim());
  return cells;
}

/**
 * Normalizes a raw parsed record (from CSV, GeoJSON properties+coords, or JSON array) into
 * a Land-local checkpoint draft clamped cleanly inside `parcelVolume`.
 */
function buildNormalizedDraft(raw, index, { parcelVolume, startIndex, defaults }) {
  const halfW = Math.max(1, Number(parcelVolume?.widthMeters || 14) / 2);
  const halfD = Math.max(1, Number(parcelVolume?.depthMeters || 14) / 2);
  const maxH = Math.max(1, Number(parcelVolume?.heightMeters || 18));

  let rawDx = raw.dx ?? raw.x;
  let rawDz = raw.dz ?? raw.z;
  let rawDy = raw.dy ?? raw.y ?? raw.elevation ?? raw.alt;

  if (
    (rawDx === undefined || rawDx === '' || rawDz === undefined || rawDz === '') &&
    raw.lat !== undefined &&
    raw.lat !== '' &&
    raw.lng !== undefined &&
    raw.lng !== ''
  ) {
    const latN = Number(raw.lat);
    const lngN = Number(raw.lng);
    if (!Number.isFinite(latN) || !Number.isFinite(lngN)) {
      return { error: `Row ${index + 1}: invalid lat/lng coordinates.` };
    }
    const local = geoToParcelLocalPoint({ lat: latN, lng: lngN, dy: rawDy }, parcelVolume);
    rawDx = local.dx;
    rawDz = local.dz;
    if (rawDy === undefined || rawDy === '') rawDy = local.dy;
  }

  if (rawDx === undefined || rawDx === '' || rawDz === undefined || rawDz === '') {
    return { error: `Row ${index + 1}: requires (dx, dz) or (lat, lng).` };
  }
  if (!Number.isFinite(Number(rawDx)) || !Number.isFinite(Number(rawDz))) {
    return { error: `Row ${index + 1}: non-numeric coordinates.` };
  }

  const shapeCand = String(raw.shape || defaults.shape || 'cylinder').trim().toLowerCase();
  const shape = CHECKPOINT_SHAPES.includes(shapeCand) ? shapeCand : defaults.shape || 'cylinder';

  const cx = clampToParcel(rawDx, -halfW, halfW);
  const cz = clampToParcel(rawDz, -halfD, halfD);
  const defaultElev = rawDy !== undefined && rawDy !== '' ? Number(rawDy) : shape === 'sphere' ? Number(defaults.dy || 1.6) : Number(defaults.dy || 0);
  const cy = clampToParcel(Number.isFinite(defaultElev) ? defaultElev : 0, 0, maxH);
  const clamped = cx.clamped || cy.clamped || cz.clamped;

  const rawCol = String(raw.color || '').trim();
  const color = HEX_COLOR_RE.test(rawCol)
    ? rawCol.toLowerCase()
    : PRESET_PALETTE[(startIndex + index) % PRESET_PALETTE.length];

  const label = String(raw.label || raw.name || raw.title || `Imported ${startIndex + index + 1}`)
    .trim()
    .slice(0, 64);

  const radiusM = round2(Math.max(0.5, Math.min(60, Number(raw.radiusM ?? raw.radius_m ?? raw.radius ?? defaults.radiusM ?? 1.6) || 1.6)));
  const widthM = round2(Math.max(0.5, Math.min(120, Number(raw.widthM ?? raw.width_m ?? raw.width ?? defaults.widthM ?? 2.5) || 2.5)));
  const depthM =
    shape === 'gate_plane'
      ? 0.5
      : round2(Math.max(0.2, Math.min(120, Number(raw.depthM ?? raw.depth_m ?? raw.depth ?? defaults.depthM ?? 2.2) || 2.2)));
  const heightM = round2(Math.max(0.5, Math.min(maxH, Number(raw.heightM ?? raw.height_m ?? raw.height ?? defaults.heightM ?? 3.0) || 3.0)));
  const yawDeg = normalizeYawDeg(raw.yawDeg ?? raw.yaw_deg ?? raw.yaw ?? defaults.yawDeg ?? 0);
  const oneWay = shape === 'gate_plane' ? parseBoolFlag(raw.oneWay ?? raw.one_way, Boolean(defaults.oneWay)) : false;
  const dwellMs = Math.max(0, Math.min(60000, Math.floor(Number(raw.dwellMs ?? raw.dwell_ms ?? raw.dwell ?? defaults.dwellMs ?? 0) || 0)));
  const requireAltitudeMatch =
    shape === 'sphere'
      ? parseBoolFlag(raw.requireAltitudeMatch ?? raw.require_altitude_match, true)
      : parseBoolFlag(raw.requireAltitudeMatch ?? raw.require_altitude_match, Boolean(defaults.requireAltitudeMatch));
  const hint = String(raw.hint || raw.description || '').trim().slice(0, 160);
  const onPassMessage = String(raw.onPassMessage ?? raw.on_pass_message ?? '').trim().slice(0, 160);

  return {
    clamped,
    checkpoint: {
      sortOrder: Math.max(0, Math.floor(Number(raw.sortOrder ?? raw.sort_order ?? startIndex + index))),
      label: label || `Imported ${startIndex + index + 1}`,
      hint,
      onPassMessage,
      shape,
      dx: cx.value,
      dy: cy.value,
      dz: cz.value,
      radiusM,
      widthM,
      depthM,
      heightM,
      yawDeg,
      oneWay,
      dwellMs,
      requireAltitudeMatch,
      color
    }
  };
}

/**
 * Parses CSV, TSV, GeoJSON (`FeatureCollection` / `Feature` / `Point` / `MultiPoint` / `LineString`),
 * or raw JSON checkpoint array text into validated parcel-local draft checkpoints.
 *
 * @param {string} rawText
 * @param {{
 *   parcelVolume?: { centerLat?: number, centerLng?: number, widthMeters?: number, depthMeters?: number, heightMeters?: number, rotationDeg?: number },
 *   startIndex?: number,
 *   defaults?: Record<string, any>
 * }} [opts]
 */
export function parseBulkCheckpointsText(
  rawText,
  { parcelVolume = { centerLat: 0, centerLng: 0, widthMeters: 14, depthMeters: 14, heightMeters: 18, rotationDeg: 0 }, startIndex = 0, defaults = {} } = {}
) {
  const text = String(rawText || '').replace(/^\uFEFF/, '').trim();
  if (!text) {
    return { ok: false, error: 'Paste or upload CSV, GeoJSON, or JSON checkpoint data first.', checkpoints: [], warnings: [], format: 'unknown', clampedCount: 0 };
  }

  const warnings = [];
  const rawRecords = [];
  let format = 'csv';

  if (text.startsWith('{') || text.startsWith('[')) {
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch (err) {
      return { ok: false, error: `Invalid JSON / GeoJSON: ${err?.message || 'parse error'}`, checkpoints: [], warnings: [], format: 'json', clampedCount: 0 };
    }

    const pushGeoFeature = (geom, props = {}, featIdx = 0) => {
      if (!geom || !geom.type) return;
      const gType = String(geom.type);
      const baseProps = props && typeof props === 'object' ? props : {};
      if (gType === 'Point' && Array.isArray(geom.coordinates) && geom.coordinates.length >= 2) {
        rawRecords.push({
          ...baseProps,
          lng: geom.coordinates[0],
          lat: geom.coordinates[1],
          ...(geom.coordinates[2] !== undefined && baseProps.dy === undefined ? { dy: geom.coordinates[2] } : {})
        });
      } else if ((gType === 'MultiPoint' || gType === 'LineString') && Array.isArray(geom.coordinates)) {
        const coords = geom.coordinates;
        for (let k = 0; k < coords.length; k += 1) {
          const c = coords[k];
          if (!Array.isArray(c) || c.length < 2) continue;
          const baseName = baseProps.label || baseProps.name || `Waypoint`;
          rawRecords.push({
            ...baseProps,
            label: `${baseName} ${k + 1}`,
            lng: c[0],
            lat: c[1],
            ...(c[2] !== undefined && baseProps.dy === undefined ? { dy: c[2] } : {})
          });
        }
      } else if (gType === 'Polygon' && Array.isArray(geom.coordinates?.[0])) {
        const ring = geom.coordinates[0];
        const limit =
          ring.length > 1 &&
          ring[0][0] === ring[ring.length - 1][0] &&
          ring[0][1] === ring[ring.length - 1][1]
            ? ring.length - 1
            : ring.length;
        for (let k = 0; k < limit; k += 1) {
          const c = ring[k];
          if (!Array.isArray(c) || c.length < 2) continue;
          rawRecords.push({
            ...baseProps,
            label: `${baseProps.label || baseProps.name || `Corner`} ${k + 1}`,
            lng: c[0],
            lat: c[1]
          });
        }
      } else {
        warnings.push(`Skipped unsupported GeoJSON geometry "${gType}" (#${featIdx + 1}).`);
      }
    };

    if (Array.isArray(parsed)) {
      format = 'json';
      for (const item of parsed) {
        if (item && typeof item === 'object') rawRecords.push(item);
      }
    } else if (parsed?.type === 'FeatureCollection' && Array.isArray(parsed.features)) {
      format = 'geojson';
      parsed.features.forEach((f, idx) => pushGeoFeature(f?.geometry, f?.properties, idx));
    } else if (parsed?.type === 'Feature') {
      format = 'geojson';
      pushGeoFeature(parsed.geometry, parsed.properties, 0);
    } else if (parsed?.type && parsed?.coordinates) {
      format = 'geojson';
      pushGeoFeature(parsed, {}, 0);
    } else if (Array.isArray(parsed?.checkpoints)) {
      format = 'json';
      for (const item of parsed.checkpoints) {
        if (item && typeof item === 'object') rawRecords.push(item);
      }
    } else {
      return { ok: false, error: 'Unsupported JSON format. Expected GeoJSON FeatureCollection/Feature/LineString or checkpoints array.', checkpoints: [], warnings: [], format: 'json', clampedCount: 0 };
    }
  } else {
    const lines = text
      .split(/\r?\n/)
      .map((l) => l.trim())
      .filter((l) => l && !l.startsWith('#'));
    if (lines.length < 2) {
      return { ok: false, error: 'CSV/TSV requires a header row (e.g. label,shape,dx,dy,dz or label,lat,lng) plus at least one data row.', checkpoints: [], warnings: [], format: 'csv', clampedCount: 0 };
    }
    const headerLine = lines[0];
    const delimiter = headerLine.includes('\t') ? '\t' : ',';
    format = delimiter === '\t' ? 'tsv' : 'csv';
    const rawHeaders = splitDelimitedLine(headerLine, delimiter).map((h) =>
      h.toLowerCase().replace(/[^a-z0-9_]/g, '')
    );
    const aliasMap = {
      name: 'label',
      title: 'label',
      label: 'label',
      order: 'sortOrder',
      sortorder: 'sortOrder',
      sort_order: 'sortOrder',
      shape: 'shape',
      type: 'shape',
      dx: 'dx',
      x: 'dx',
      dy: 'dy',
      y: 'dy',
      elevation: 'dy',
      alt: 'dy',
      dz: 'dz',
      z: 'dz',
      lat: 'lat',
      latitude: 'lat',
      lng: 'lng',
      lon: 'lng',
      longitude: 'lng',
      radius: 'radiusM',
      radiusm: 'radiusM',
      radius_m: 'radiusM',
      width: 'widthM',
      widthm: 'widthM',
      width_m: 'widthM',
      depth: 'depthM',
      depthm: 'depthM',
      depth_m: 'depthM',
      height: 'heightM',
      heightm: 'heightM',
      height_m: 'heightM',
      yaw: 'yawDeg',
      yawdeg: 'yawDeg',
      yaw_deg: 'yawDeg',
      oneway: 'oneWay',
      one_way: 'oneWay',
      dwell: 'dwellMs',
      dwellms: 'dwellMs',
      dwell_ms: 'dwellMs',
      requirealtitudematch: 'requireAltitudeMatch',
      require_altitude_match: 'requireAltitudeMatch',
      color: 'color',
      hint: 'hint',
      onpassmessage: 'onPassMessage',
      on_pass_message: 'onPassMessage'
    };
    const headers = rawHeaders.map((h) => aliasMap[h] || h);
    const hasLocal = headers.includes('dx') && headers.includes('dz');
    const hasGeo = headers.includes('lat') && headers.includes('lng');
    if (!hasLocal && !hasGeo) {
      return {
        ok: false,
        error: 'CSV header must contain either (dx, dz) columns or (lat, lng) columns.',
        checkpoints: [],
        warnings: [],
        format,
        clampedCount: 0
      };
    }
    for (let li = 1; li < lines.length; li += 1) {
      const cells = splitDelimitedLine(lines[li], delimiter);
      const rec = {};
      for (let ci = 0; ci < headers.length; ci += 1) {
        const key = headers[ci];
        if (!key) continue;
        if (cells[ci] !== undefined && cells[ci] !== '') rec[key] = cells[ci];
      }
      rawRecords.push(rec);
    }
  }

  if (rawRecords.length > MAX_BULK_IMPORT_COUNT) {
    warnings.push(`Truncated import to ${MAX_BULK_IMPORT_COUNT} checkpoints (split larger files into multiple imports).`);
    rawRecords.length = MAX_BULK_IMPORT_COUNT;
  }

  const checkpoints = [];
  let clampedCount = 0;
  for (let i = 0; i < rawRecords.length; i += 1) {
    const built = buildNormalizedDraft(rawRecords[i], i, { parcelVolume, startIndex, defaults });
    if (built.error) {
      warnings.push(built.error);
      continue;
    }
    if (built.clamped) clampedCount += 1;
    checkpoints.push(built.checkpoint);
  }

  if (checkpoints.length === 0) {
    return {
      ok: false,
      error: warnings[0] || 'No valid checkpoint rows found.',
      checkpoints: [],
      warnings,
      format,
      clampedCount: 0
    };
  }

  if (clampedCount > 0) {
    warnings.push(`Clamped ${clampedCount} coordinate(s) inside this Land's 3D boundary.`);
  }

  return {
    ok: true,
    format,
    checkpoints,
    clampedCount,
    warnings
  };
}

/**
 * Exports a list of checkpoints into a portable GeoJSON `FeatureCollection` preserving both
 * world `[lng, lat, dy]` coordinates and exact parcel-local geometry `properties`.
 */
export function exportCheckpointsToGeoJson(checkpoints, { groupName = 'SPRAY.LAND Checkpoints', parcelId = '', parcelVolume = {} } = {}) {
  const ordered = [...(checkpoints || [])].sort(
    (a, b) => Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0)
  );
  const features = ordered.map((cp, idx) => {
    const world =
      Number.isFinite(Number(cp.cachedLat)) &&
      Number.isFinite(Number(cp.cachedLng)) &&
      (Number(cp.cachedLat) !== 0 || Number(cp.cachedLng) !== 0)
        ? { lat: Number(cp.cachedLat), lng: Number(cp.cachedLng) }
        : checkpointLocalToWorldLatLng({ dx: Number(cp.dx || 0), dz: Number(cp.dz || 0) }, parcelVolume);
    return {
      type: 'Feature',
      geometry: {
        type: 'Point',
        coordinates: [world.lng, world.lat, Number(cp.dy || 0)]
      },
      properties: {
        sortOrder: Number(cp.sortOrder ?? cp.sort_order ?? idx),
        label: cp.label || `Checkpoint ${idx + 1}`,
        shape: cp.shape || 'cylinder',
        dx: Number(cp.dx || 0),
        dy: Number(cp.dy || 0),
        dz: Number(cp.dz || 0),
        radiusM: Number(cp.radiusM ?? cp.radius_m ?? 2.0),
        widthM: Number(cp.widthM ?? cp.width_m ?? 2.5),
        depthM: Number(cp.depthM ?? cp.depth_m ?? 2.5),
        heightM: Number(cp.heightM ?? cp.height_m ?? 3.0),
        yawDeg: Number(cp.yawDeg ?? cp.yaw_deg ?? 0),
        oneWay: Boolean(cp.oneWay ?? cp.one_way),
        dwellMs: Number(cp.dwellMs ?? cp.dwell_ms ?? 0),
        requireAltitudeMatch: Boolean(cp.requireAltitudeMatch ?? cp.require_altitude_match),
        color: cp.color || '#00f0ff',
        hint: cp.hint || ''
      }
    };
  });
  return {
    type: 'FeatureCollection',
    name: groupName,
    parcelId,
    features
  };
}

/**
 * Exports a list of checkpoints into a compact `spray-checkpoints-v1` JSON document
 * ready to re-import (auto-chunked in batches of 200) or pass directly to MCP `add_checkpoints_batch`.
 */
export function exportCheckpointsToJson(checkpoints, { groupName = 'SPRAY.LAND Checkpoints', parcelId = '' } = {}) {
  const ordered = [...(checkpoints || [])].sort(
    (a, b) => Number(a.sortOrder ?? a.sort_order ?? 0) - Number(b.sortOrder ?? b.sort_order ?? 0)
  );
  return {
    schemaVersion: 'spray-checkpoints-v1',
    name: groupName,
    parcelId,
    checkpoints: ordered.map((cp, idx) => ({
      sortOrder: Number(cp.sortOrder ?? cp.sort_order ?? idx),
      label: cp.label || `Checkpoint ${idx + 1}`,
      shape: cp.shape || 'cylinder',
      dx: Number(cp.dx || 0),
      dy: Number(cp.dy || 0),
      dz: Number(cp.dz || 0),
      radiusM: Number(cp.radiusM ?? cp.radius_m ?? 2.0),
      widthM: Number(cp.widthM ?? cp.width_m ?? 2.5),
      depthM: Number(cp.depthM ?? cp.depth_m ?? 2.5),
      heightM: Number(cp.heightM ?? cp.height_m ?? 3.0),
      yawDeg: Number(cp.yawDeg ?? cp.yaw_deg ?? 0),
      oneWay: Boolean(cp.oneWay ?? cp.one_way),
      dwellMs: Number(cp.dwellMs ?? cp.dwell_ms ?? 0),
      requireAltitudeMatch: Boolean(cp.requireAltitudeMatch ?? cp.require_altitude_match),
      color: cp.color || '#00f0ff',
      hint: cp.hint || ''
    }))
  };
}
