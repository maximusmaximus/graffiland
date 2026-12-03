import * as THREE from 'three';

/**
 * Mobile AR Preview High-Quality Focused Land Renderer Engine.
 *
 * When a user on mobile frames >= 90% of a specific land inside Preview view,
 * this module:
 *  1. Computes exact 3D oriented-volume screen coverage for each visible land
 *     (48 trilinear sample points per land prism with hysteresis at 90% enter / 84% hold).
 *  2. Profiles the live browser, GPU, WebGL capabilities, viewport pixel budget, and
 *     network connection (`navigator.connection`) to select the highest sustainable tier
 *     (`ultra` -> `high` -> `balanced` -> `saver`).
 *  3. Runs a smooth frame-time EMA governor so quality dynamically steps down under
 *     GPU pressure and steps back up when smooth, preventing frame drops or WebGL OOM.
 *  4. Computes tight shadow-frustum bounds & crisp hero PBR overrides exclusively for
 *     the focused land so off-focus/distant lands remain lightweight.
 */

export const PREVIEW_HQ_ENTER_THRESHOLD = 0.9;
export const PREVIEW_HQ_EXIT_THRESHOLD = 0.84;
export const PREVIEW_HQ_MIN_PROJECTED_SPAN = 0.04;

export const QUALITY_TIER_ORDER = Object.freeze(['saver', 'balanced', 'high', 'ultra']);

export const QUALITY_TIER_PRESETS = Object.freeze({
  saver: Object.freeze({
    tier: 'saver',
    label: 'Connection Saver HQ',
    maxPixelRatioCap: 1.5,
    maxFramebufferPixels: 2_200_000,
    shadowMapSize: 0,
    shadowRadius: 1,
    enableShadows: false,
    enableRimLight: false,
    maxAnisotropyCap: 4,
    envResolutionTier: 'standard',
    envRefreshIntervalMs: 0,
    toneMappingExposure: 1.1,
    envMapBoost: 1.16,
    maxHydratedSculptures: 12,
    concurrentModelLoads: 1,
    allowKtx2: true
  }),
  balanced: Object.freeze({
    tier: 'balanced',
    label: 'Balanced HQ',
    maxPixelRatioCap: 2.0,
    maxFramebufferPixels: 3_200_000,
    shadowMapSize: 1024,
    shadowRadius: 2.0,
    enableShadows: true,
    enableRimLight: false,
    maxAnisotropyCap: 8,
    envResolutionTier: 'standard',
    envRefreshIntervalMs: 1600,
    toneMappingExposure: 1.12,
    envMapBoost: 1.24,
    maxHydratedSculptures: 24,
    concurrentModelLoads: 2,
    allowKtx2: true
  }),
  high: Object.freeze({
    tier: 'high',
    label: 'High Quality',
    maxPixelRatioCap: 2.5,
    maxFramebufferPixels: 4_600_000,
    shadowMapSize: 1024,
    shadowRadius: 2.25,
    enableShadows: true,
    enableRimLight: true,
    maxAnisotropyCap: 12,
    envResolutionTier: 'standard',
    envRefreshIntervalMs: 950,
    toneMappingExposure: 1.13,
    envMapBoost: 1.32,
    maxHydratedSculptures: 36,
    concurrentModelLoads: 4,
    allowKtx2: true
  }),
  ultra: Object.freeze({
    tier: 'ultra',
    label: 'Ultra Studio HQ',
    maxPixelRatioCap: 3.0,
    maxFramebufferPixels: 6_200_000,
    shadowMapSize: 2048,
    shadowRadius: 2.5,
    enableShadows: true,
    enableRimLight: true,
    maxAnisotropyCap: 16,
    envResolutionTier: 'ultra',
    envRefreshIntervalMs: 650,
    toneMappingExposure: 1.15,
    envMapBoost: 1.4,
    maxHydratedSculptures: 64,
    concurrentModelLoads: 6,
    allowKtx2: true
  })
});

const _invWorld = new THREE.Matrix4();
const _sampleWorld = new THREE.Vector3();
const _sampleLocal = new THREE.Vector3();
const _sampleNdc = new THREE.Vector3();
const _bEdge0 = new THREE.Vector3();
const _bEdge1 = new THREE.Vector3();
const _tEdge0 = new THREE.Vector3();
const _tEdge1 = new THREE.Vector3();
const _bInterp = new THREE.Vector3();
const _tInterp = new THREE.Vector3();
const _tmpCorner = new THREE.Vector3();

// 4 x 3 x 4 = 48 oriented trilinear volume sample coordinates (u, v, w in [0, 1])
const GRID_UV = Object.freeze([0, 1 / 3, 2 / 3, 1]);
const GRID_W = Object.freeze([0, 0.5, 1]);

function clamp(v, min, max) {
  return Math.max(min, Math.min(max, v));
}

function tierIndex(tier) {
  const idx = QUALITY_TIER_ORDER.indexOf(String(tier || ''));
  return idx >= 0 ? idx : 1;
}

function toVec3(pt) {
  if (!pt) return null;
  const x = Number(pt.x);
  const y = Number(pt.y);
  const z = Number(pt.z);
  if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) return null;
  return new THREE.Vector3(x, y, z);
}

/**
 * Resolves a concrete tier configuration clamped to the hardware's native DPR,
 * GPU anisotropy limit, texture size, and safe viewport pixel buffer budget.
 *
 * @param {string} tier
 * @param {{
 *   nativeDpr?: number,
 *   gpuMaxAnisotropy?: number,
 *   gpuMaxTextureSize?: number,
 *   viewportWidth?: number,
 *   viewportHeight?: number
 * }} [hw]
 */
export function resolveTierRuntimeConfig(tier, hw = {}) {
  const base = QUALITY_TIER_PRESETS[tier] || QUALITY_TIER_PRESETS.balanced;
  const nativeDpr = clamp(Number(hw.nativeDpr) || 1, 1, 4);
  const gpuMaxAniso = clamp(Number(hw.gpuMaxAnisotropy) || 8, 1, 16);
  const gpuMaxTex = Number(hw.gpuMaxTextureSize) || 4096;
  const vw = Math.max(1, Number(hw.viewportWidth) || 390);
  const vh = Math.max(1, Number(hw.viewportHeight) || 844);

  // Respect both the tier DPR cap AND safe framebuffer pixel cap (prevents mobile WebGL OOM)
  const pixelBudgetMaxDpr = Math.sqrt(base.maxFramebufferPixels / (vw * vh));
  const targetPixelRatio = Number(
    clamp(Math.min(nativeDpr, base.maxPixelRatioCap, pixelBudgetMaxDpr), 1, 3.0).toFixed(2)
  );

  const rawShadow = base.enableShadows ? base.shadowMapSize : 0;
  const shadowMapSize =
    rawShadow > 0
      ? Math.min(rawShadow, gpuMaxTex >= 4096 ? rawShadow : 1024)
      : 0;

  return {
    ...base,
    targetPixelRatio,
    anisotropy: Math.max(1, Math.min(gpuMaxAniso, base.maxAnisotropyCap)),
    shadowMapSize,
    enableShadows: Boolean(base.enableShadows && shadowMapSize > 0)
  };
}

/**
 * Profiles live browser, WebGL GPU, and network connection capabilities to determine
 * the highest sustainable Preview HQ ceiling ("best that the connection and browser can take").
 *
 * @param {{
 *   navigatorObj?: any,
 *   windowObj?: any,
 *   renderer?: any,
 *   viewportWidth?: number,
 *   viewportHeight?: number
 * }} [env]
 */
export function detectPreviewQualityCapability({
  navigatorObj = typeof navigator !== 'undefined' ? navigator : null,
  windowObj = typeof window !== 'undefined' ? window : null,
  renderer = null,
  viewportWidth = 0,
  viewportHeight = 0
} = {}) {
  const conn =
    navigatorObj?.connection ||
    navigatorObj?.mozConnection ||
    navigatorObj?.webkitConnection ||
    null;

  const saveData = Boolean(conn?.saveData);
  const effectiveType = String(conn?.effectiveType || '').toLowerCase();
  const downlink = Number.isFinite(Number(conn?.downlink)) ? Number(conn.downlink) : null;
  const rtt = Number.isFinite(Number(conn?.rtt)) ? Number(conn.rtt) : null;

  // Connection tiering: fast (5G / Wi-Fi / strong 4G), moderate (3G / slower 4G), constrained (2G / saveData)
  let networkTier = 'fast';
  if (
    saveData ||
    effectiveType === 'slow-2g' ||
    effectiveType === '2g' ||
    (downlink !== null && downlink > 0 && downlink < 1.2) ||
    (rtt !== null && rtt >= 450)
  ) {
    networkTier = 'constrained';
  } else if (
    effectiveType === '3g' ||
    (downlink !== null && downlink > 0 && downlink < 4.5) ||
    (rtt !== null && rtt >= 220)
  ) {
    networkTier = 'moderate';
  }

  const nativeDpr = clamp(Number(windowObj?.devicePixelRatio) || 1, 1, 4);
  const caps = renderer?.capabilities || null;
  const isWebGL2 = caps ? Boolean(caps.isWebGL2) : true;
  const gpuMaxTextureSize = Number(caps?.maxTextureSize) || 8192;
  const gpuMaxAnisotropy =
    typeof caps?.getMaxAnisotropy === 'function'
      ? Math.max(1, Math.min(16, Number(caps.getMaxAnisotropy()) || 8))
      : 8;

  const rawMem = Number(navigatorObj?.deviceMemory);
  // Safari/iOS intentionally omits navigator.deviceMemory; infer sensibly from DPR + maxTextureSize
  const deviceMemoryGb =
    Number.isFinite(rawMem) && rawMem > 0
      ? rawMem
      : nativeDpr >= 2.5 && gpuMaxTextureSize >= 8192
      ? 6
      : 4;
  const hardwareConcurrency = Math.max(
    1,
    Number.isFinite(Number(navigatorObj?.hardwareConcurrency))
      ? Number(navigatorObj.hardwareConcurrency)
      : 4
  );

  // GPU / Browser ceiling
  let browserTier = 'high';
  if (!isWebGL2 || gpuMaxTextureSize < 4096 || deviceMemoryGb <= 2 || hardwareConcurrency <= 2) {
    browserTier = 'balanced';
    if (deviceMemoryGb <= 1 || gpuMaxTextureSize < 2048) {
      browserTier = 'saver';
    }
  } else if (
    isWebGL2 &&
    gpuMaxTextureSize >= 8192 &&
    deviceMemoryGb >= 4 &&
    hardwareConcurrency >= 4 &&
    (nativeDpr >= 2 || gpuMaxAnisotropy >= 8)
  ) {
    browserTier = 'ultra';
  }

  // Network ceiling caps hydration & texture/render aggressiveness to what the connection can take
  const networkMaxTier =
    networkTier === 'constrained'
      ? 'saver'
      : networkTier === 'moderate'
      ? 'balanced'
      : 'ultra';

  const ceilingIndex = Math.min(tierIndex(browserTier), tierIndex(networkMaxTier));
  const maxCeilingTier = QUALITY_TIER_ORDER[ceilingIndex];

  const vw =
    Number(viewportWidth) > 0
      ? Number(viewportWidth)
      : Number(windowObj?.innerWidth) || 390;
  const vh =
    Number(viewportHeight) > 0
      ? Number(viewportHeight)
      : Number(windowObj?.innerHeight) || 844;

  const hw = {
    nativeDpr,
    gpuMaxAnisotropy,
    gpuMaxTextureSize,
    viewportWidth: vw,
    viewportHeight: vh
  };

  return {
    networkTier,
    browserTier,
    maxCeilingTier,
    saveData,
    effectiveType,
    downlink,
    rtt,
    isWebGL2,
    deviceMemoryGb,
    hardwareConcurrency,
    hw,
    config: resolveTierRuntimeConfig(maxCeilingTier, hw)
  };
}

/**
 * Creates a smooth real-time FPS / frame-time adaptive governor for Preview HQ mode.
 * Starts at the device's `maxCeilingTier` and gracefully steps down if sustained frame time
 * drops below ~35 fps, then climbs back up when sustained smooth (~52+ fps).
 */
export function createAdaptiveQualityGovernor(capability) {
  const ceilingTier = capability?.maxCeilingTier || 'high';
  return {
    capability,
    ceilingIndex: tierIndex(ceilingTier),
    currentIndex: tierIndex(ceilingTier),
    emaFrameMs: 16.7,
    slowStreakMs: 0,
    fastStreakMs: 0,
    lastTransitionAtMs: 0
  };
}

/**
 * Steps the live frame-time governor with the latest frame delta (`dtMs`).
 * Returns `{ tier, config, changed, emaFrameMs }`.
 */
export function stepAdaptiveQualityGovernor(gov, { dtMs = 16.7, nowMs = 0, active = true } = {}) {
  if (!gov) {
    const fallbackConfig = resolveTierRuntimeConfig('balanced');
    return { tier: 'balanced', config: fallbackConfig, changed: false, emaFrameMs: 16.7 };
  }
  const safeDt = clamp(Number(dtMs) || 16.7, 4, 120);
  if (!active) {
    gov.slowStreakMs = 0;
    gov.fastStreakMs = 0;
    const tier = QUALITY_TIER_ORDER[gov.currentIndex];
    return {
      tier,
      config: resolveTierRuntimeConfig(tier, gov.capability?.hw),
      changed: false,
      emaFrameMs: gov.emaFrameMs
    };
  }

  gov.emaFrameMs = gov.emaFrameMs * 0.88 + safeDt * 0.12;
  let changed = false;
  const sinceShift = nowMs - (gov.lastTransitionAtMs || 0);

  if (gov.emaFrameMs > 28) {
    gov.slowStreakMs += safeDt;
    gov.fastStreakMs = 0;
    if (gov.slowStreakMs >= 1400 && sinceShift >= 2500 && gov.currentIndex > 0) {
      gov.currentIndex -= 1;
      gov.slowStreakMs = 0;
      gov.lastTransitionAtMs = nowMs;
      changed = true;
    }
  } else if (gov.emaFrameMs < 19.5) {
    gov.fastStreakMs += safeDt;
    gov.slowStreakMs = 0;
    if (
      gov.fastStreakMs >= 4000 &&
      sinceShift >= 2500 &&
      gov.currentIndex < gov.ceilingIndex
    ) {
      gov.currentIndex += 1;
      gov.fastStreakMs = 0;
      gov.lastTransitionAtMs = nowMs;
      changed = true;
    }
  } else {
    gov.slowStreakMs = Math.max(0, gov.slowStreakMs - safeDt * 0.5);
    gov.fastStreakMs = Math.max(0, gov.fastStreakMs - safeDt * 0.5);
  }

  const tier = QUALITY_TIER_ORDER[gov.currentIndex];
  return {
    tier,
    config: resolveTierRuntimeConfig(tier, gov.capability?.hw),
    changed,
    emaFrameMs: Number(gov.emaFrameMs.toFixed(1))
  };
}

/**
 * Computes what fraction (0..1) of a land's 3D prism volume is currently visible inside
 * the camera preview viewport by projecting a deterministic 48-point oriented 3D grid
 * across the prism's 8 corners `[b0, b1, b2, b3, t0, t1, t2, t3]`.
 *
 * @param {{
 *   cornersLocal?: Array<THREE.Vector3 | { x: number, y: number, z: number }>,
 *   cornersWorld?: Array<THREE.Vector3 | { x: number, y: number, z: number }>,
 *   nearbyGroupMatrixWorld?: THREE.Matrix4 | null,
 *   camera: THREE.Camera
 * }} params
 */
export function computeLandViewportCoverage({
  cornersLocal = null,
  cornersWorld = null,
  nearbyGroupMatrixWorld = null,
  camera = null
}) {
  const empty = {
    visibleFraction: 0,
    visiblePct: 0,
    visibleSamples: 0,
    totalSamples: 0,
    projectedWidth: 0,
    projectedHeight: 0,
    screenCoverageRatio: 0,
    worldBounds: null
  };
  if (!camera) return empty;

  const rawCorners = Array.isArray(cornersWorld) && cornersWorld.length >= 8
    ? cornersWorld
    : Array.isArray(cornersLocal) && cornersLocal.length >= 8
    ? cornersLocal
    : null;
  if (!rawCorners) return empty;

  const applyMatrix = !cornersWorld && Boolean(nearbyGroupMatrixWorld);
  const worldPts = [];
  let minX = Infinity;
  let minY = Infinity;
  let minZ = Infinity;
  let maxX = -Infinity;
  let maxY = -Infinity;
  let maxZ = -Infinity;

  for (let i = 0; i < 8; i += 1) {
    const p = toVec3(rawCorners[i]);
    if (!p) return empty;
    if (applyMatrix) p.applyMatrix4(nearbyGroupMatrixWorld);
    worldPts.push(p);
    if (p.x < minX) minX = p.x;
    if (p.y < minY) minY = p.y;
    if (p.z < minZ) minZ = p.z;
    if (p.x > maxX) maxX = p.x;
    if (p.y > maxY) maxY = p.y;
    if (p.z > maxZ) maxZ = p.z;
  }

  if (typeof camera.updateMatrixWorld === 'function') {
    camera.updateMatrixWorld();
  }
  if (camera.matrixWorldInverse) {
    _invWorld.copy(camera.matrixWorldInverse);
  } else {
    _invWorld.copy(camera.matrixWorld).invert();
  }

  // Oriented quad corners: bottom (b0->b1->b2->b3) and top (t0->t1->t2->t3)
  const [b0, b1, b2, b3, t0, t1, t2, t3] = worldPts;

  let totalSamples = 0;
  let visibleSamples = 0;
  let minScreenX = Infinity;
  let maxScreenX = -Infinity;
  let minScreenY = Infinity;
  let maxScreenY = -Infinity;

  for (let wi = 0; wi < GRID_W.length; wi += 1) {
    const w = GRID_W[wi];
    for (let ui = 0; ui < GRID_UV.length; ui += 1) {
      const u = GRID_UV[ui];
      _bEdge0.lerpVectors(b0, b1, u);
      _bEdge1.lerpVectors(b3, b2, u);
      _tEdge0.lerpVectors(t0, t1, u);
      _tEdge1.lerpVectors(t3, t2, u);
      for (let vi = 0; vi < GRID_UV.length; vi += 1) {
        const v = GRID_UV[vi];
        _bInterp.lerpVectors(_bEdge0, _bEdge1, v);
        _tInterp.lerpVectors(_tEdge0, _tEdge1, v);
        _sampleWorld.lerpVectors(_bInterp, _tInterp, w);
        totalSamples += 1;

        _sampleLocal.copy(_sampleWorld).applyMatrix4(_invWorld);
        if (_sampleLocal.z >= -0.05) continue;

        _sampleNdc.copy(_sampleWorld).project(camera);
        if (
          !Number.isFinite(_sampleNdc.x) ||
          !Number.isFinite(_sampleNdc.y) ||
          !Number.isFinite(_sampleNdc.z)
        ) {
          continue;
        }
        const sx = (_sampleNdc.x + 1) * 0.5;
        const sy = (1 - _sampleNdc.y) * 0.5;
        if (
          _sampleNdc.x >= -1 &&
          _sampleNdc.x <= 1 &&
          _sampleNdc.y >= -1 &&
          _sampleNdc.y <= 1 &&
          _sampleNdc.z >= -1 &&
          _sampleNdc.z <= 1
        ) {
          visibleSamples += 1;
          if (sx < minScreenX) minScreenX = sx;
          if (sx > maxScreenX) maxScreenX = sx;
          if (sy < minScreenY) minScreenY = sy;
          if (sy > maxScreenY) maxScreenY = sy;
        }
      }
    }
  }

  const visibleFraction = totalSamples > 0 ? visibleSamples / totalSamples : 0;
  const projectedWidth =
    maxScreenX > minScreenX ? clamp(maxScreenX, 0, 1) - clamp(minScreenX, 0, 1) : 0;
  const projectedHeight =
    maxScreenY > minScreenY ? clamp(maxScreenY, 0, 1) - clamp(minScreenY, 0, 1) : 0;
  const screenCoverageRatio = Number((projectedWidth * projectedHeight).toFixed(4));

  return {
    visibleFraction: Number(visibleFraction.toFixed(4)),
    visiblePct: Math.round(visibleFraction * 100),
    visibleSamples,
    totalSamples,
    projectedWidth: Number(projectedWidth.toFixed(4)),
    projectedHeight: Number(projectedHeight.toFixed(4)),
    screenCoverageRatio,
    worldBounds: {
      minX,
      minY,
      minZ,
      maxX,
      maxY,
      maxZ,
      centerX: (minX + maxX) * 0.5,
      centerY: (minY + maxY) * 0.5,
      centerZ: (minZ + maxZ) * 0.5,
      width: Math.max(0.5, maxX - minX),
      height: Math.max(0.5, maxY - minY),
      depth: Math.max(0.5, maxZ - minZ)
    }
  };
}

/**
 * Evaluates all rendered land prisms in Preview view and returns the specific land
 * that meets the >= 90% in-view framing threshold (with smooth hysteresis at 84%
 * for the currently focused land so minor hand tremor never flickers quality).
 *
 * @param {{
 *   prismNodes: Array<any>,
 *   nearbyGroupMatrixWorld?: THREE.Matrix4 | null,
 *   camera: THREE.Camera | null,
 *   currentHqParcelId?: string,
 *   selectedLandId?: string,
 *   enterThreshold?: number,
 *   exitThreshold?: number,
 *   minProjectedSpan?: number
 * }} params
 */
export function selectPreviewHighQualityLand({
  prismNodes = [],
  nearbyGroupMatrixWorld = null,
  camera = null,
  currentHqParcelId = '',
  selectedLandId = '',
  enterThreshold = PREVIEW_HQ_ENTER_THRESHOLD,
  exitThreshold = PREVIEW_HQ_EXIT_THRESHOLD,
  minProjectedSpan = PREVIEW_HQ_MIN_PROJECTED_SPAN
} = {}) {
  if (!camera || !Array.isArray(prismNodes) || prismNodes.length === 0) return null;

  const cleanCurrent = String(currentHqParcelId || '').trim();
  const cleanSelected = String(selectedLandId || '').trim();
  const candidates = [];

  for (const node of prismNodes) {
    const ud = node?.userData;
    const parcelId = String(ud?.parcelId || '').trim();
    if (!parcelId || !Array.isArray(ud?.cornersLocal) || ud.cornersLocal.length < 8) continue;

    const cov = computeLandViewportCoverage({
      cornersLocal: ud.cornersLocal,
      nearbyGroupMatrixWorld,
      camera
    });
    const required = parcelId === cleanCurrent ? exitThreshold : enterThreshold;
    const isLargeEnough =
      cov.projectedWidth >= minProjectedSpan || cov.projectedHeight >= minProjectedSpan;
    if (cov.visibleFraction >= required && isLargeEnough) {
      candidates.push({
        parcelId,
        displayName: ud.displayName || 'Nearby Land',
        distanceMeters: Number(ud.distanceMeters) || 0,
        isSelected: Boolean(cleanSelected && parcelId === cleanSelected),
        isCurrent: Boolean(cleanCurrent && parcelId === cleanCurrent),
        ...cov
      });
    }
  }

  if (candidates.length === 0) return null;

  candidates.sort((a, b) => {
    if (a.isSelected !== b.isSelected) return a.isSelected ? -1 : 1;
    // Prefer the most prominently framed land (largest viewport area), then highest visible %, then closest
    if (Math.abs(b.screenCoverageRatio - a.screenCoverageRatio) > 0.015) {
      return b.screenCoverageRatio - a.screenCoverageRatio;
    }
    if (Math.abs(b.visibleFraction - a.visibleFraction) > 0.02) {
      return b.visibleFraction - a.visibleFraction;
    }
    return a.distanceMeters - b.distanceMeters;
  });

  return candidates[0];
}

/**
 * Produces an enhanced Hero HQ sharpness profile exclusively for the 90%-framed land:
 * eliminates distance haze, desaturation, roughness softening, opacity attenuation,
 * CSS blur, and coarse voxel LOD while enabling maximum GPU anisotropy & crisp shadows.
 */
export function applyPreviewHqFocusToSharpness(baseSharpness, tierConfig = null) {
  const cfg = tierConfig || resolveTierRuntimeConfig('high');
  return {
    ...(baseSharpness || {}),
    inVisibleRange: true,
    sharpness: 1,
    sharpnessPct: 100,
    tier: 'ultra',
    tierLabel: cfg.label || 'Ultra Studio HQ',
    simplifyVoxelLod: false,
    anisotropyRatio: 1,
    enableShadows: Boolean(cfg.enableShadows),
    atmosphericHaze: 0,
    saturationScale: 1,
    emissiveScale: 1,
    sculptureOpacity: 1,
    roughnessSoftening: 0,
    envMapBoost: Number(cfg.envMapBoost || 1.35),
    prismOpacityScale: 1,
    canvasBlurPx: 0,
    pixelRatioScale: 1,
    isPreviewHqFocus: true
  };
}

/**
 * Computes a tight orthographic shadow-camera frustum + directional key-light placement
 * directly centered on the 90%-framed land's 3D world bounds so every shadow-map texel
 * renders razor-sharp shadows exclusively for that land.
 */
export function computeTightLandShadowFrustum(worldBounds, solarDir = null) {
  if (!worldBounds) return null;
  const halfSpan = clamp(
    Math.hypot(worldBounds.width * 0.5, worldBounds.depth * 0.5) + 1.4,
    3.5,
    22
  );
  const verticalSpan = clamp(worldBounds.height + 2.5, 4, 24);
  const frustumBound = Math.max(halfSpan, verticalSpan * 0.65);

  const sx = Number(solarDir?.x);
  const sy = Number(solarDir?.y);
  const sz = Number(solarDir?.z);
  const hasSolar = Number.isFinite(sx) && Number.isFinite(sy) && Number.isFinite(sz);
  _tmpCorner.set(hasSolar ? sx : 5.5, hasSolar ? Math.max(6.5, sy) : 11, hasSolar ? sz : 4.2);
  if (_tmpCorner.lengthSq() < 1e-4) _tmpCorner.set(5.5, 11, 4.2);
  _tmpCorner.normalize();

  const lightDist = Math.max(14, frustumBound * 1.9);
  return {
    target: {
      x: worldBounds.centerX,
      y: worldBounds.minY + Math.min(worldBounds.height * 0.35, 3),
      z: worldBounds.centerZ
    },
    lightPosition: {
      x: worldBounds.centerX + _tmpCorner.x * lightDist,
      y: worldBounds.minY + _tmpCorner.y * lightDist,
      z: worldBounds.centerZ + _tmpCorner.z * lightDist
    },
    rimPosition: {
      x: worldBounds.centerX - _tmpCorner.x * lightDist * 0.85,
      y: worldBounds.minY + Math.max(5.5, worldBounds.height * 0.9),
      z: worldBounds.centerZ - _tmpCorner.z * lightDist * 0.85
    },
    frustumBound: Number(frustumBound.toFixed(2)),
    near: 0.5,
    far: Number((lightDist + frustumBound * 2.5).toFixed(2)),
    groundY: Number((worldBounds.minY - 0.015).toFixed(3)),
    catcherWidth: Number(clamp(worldBounds.width * 1.35, 4, 36).toFixed(2)),
    catcherDepth: Number(clamp(worldBounds.depth * 1.35, 4, 36).toFixed(2))
  };
}
