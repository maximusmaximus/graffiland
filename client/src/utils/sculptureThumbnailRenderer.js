import * as THREE from 'three';
import {
  OG_IMAGE_HEIGHT,
  OG_SAFE_ZONES,
  selectBestSculptureCameraAngle
} from '../../../shared/landOgImage.mjs';
import { buildVoxelGroup, disposeObject3D } from '../components/VoxelEngine3D.js';
import { resolveApiUrl } from './api.js';
import {
  enforceCrispTexturesAndShading,
  loadCustomModelObject
} from './customModelLoader.js';
import {
  applyUnifiedRendererSettings,
  attachUnifiedStudioLighting
} from './modelRenderContinuity.js';

const THUMB_WIDTH = 256;
const THUMB_HEIGHT = 256;
const MAX_CACHE_ENTRIES = 120;
export const OFFSCREEN_THUMB_IDLE_DISPOSE_MS = 15000;

const thumbCache = new Map();
const inflightBySig = new Map();
let renderChain = Promise.resolve();
let sharedCtx = null;
let webglUnavailable = false;
let activeThumbRenderCount = 0;
let idleDisposeTimer = null;

function cancelIdleDisposeTimer() {
  if (idleDisposeTimer) {
    clearTimeout(idleDisposeTimer);
    idleDisposeTimer = null;
  }
}

export function hasActiveThumbnailWebglContext() {
  return Boolean(sharedCtx);
}

export function disposeIdleThumbnailContext() {
  cancelIdleDisposeTimer();
  if (!sharedCtx || activeThumbRenderCount > 0) return false;
  const ctx = sharedCtx;
  sharedCtx = null;
  try {
    if (ctx.scene) ctx.scene.environment = null;
    ctx.envRT?.dispose?.();
    ctx.renderer?.dispose?.();
    ctx.renderer?.forceContextLoss?.();
  } catch {
    // ignore WebGL teardown errors on already-lost contexts
  }
  return true;
}

function scheduleIdleDispose(delayMs = OFFSCREEN_THUMB_IDLE_DISPOSE_MS) {
  cancelIdleDisposeTimer();
  if (!sharedCtx || activeThumbRenderCount > 0) return;
  idleDisposeTimer = setTimeout(() => {
    idleDisposeTimer = null;
    disposeIdleThumbnailContext();
  }, Math.max(0, Number(delayMs) || 0));
  if (typeof idleDisposeTimer?.unref === 'function') {
    idleDisposeTimer.unref();
  }
}

export function hasLive3dThumbnailGeometry(sc) {
  if (!sc) return false;
  const isCustom3d = Boolean(
    (sc.modelType === 'custom-3d' || sc.customModel?.format) && sc.customModel?.format
  );
  const hasVoxels = Array.isArray(sc.voxels) && sc.voxels.length > 0;
  return isCustom3d || hasVoxels;
}

const PNG_IEND_BASE64_RE = /(?:AAAAAElFTkSuQmCC|AAAABJRU5ErkJggg={0,2}|AAAASUVORK5CYII=?)$/;
const MIN_TRUNCATED_PNG_CHECK_CHARS = 65536;

export function isTruncatedPngDataUrl(raw) {
  const str = String(raw || '').trim();
  if (!str.startsWith('data:image/png;base64,')) return false;
  if (str.length < MIN_TRUNCATED_PNG_CHECK_CHARS) return false;
  return !PNG_IEND_BASE64_RE.test(str);
}

export function resolveDirectPreviewUrl(sc) {
  const candidates = [sc?.previewDataUrl, sc?.ogPreviewUrl];
  for (const candidate of candidates) {
    const raw = String(candidate || '').trim();
    if (!raw) continue;
    if (raw.startsWith('data:image/')) {
      if (isTruncatedPngDataUrl(raw)) continue;
      return raw;
    }
    if (raw.startsWith('https://') || raw.startsWith('http://')) {
      return raw;
    }
    if (raw.startsWith('/')) {
      return resolveApiUrl(raw) || raw;
    }
  }
  return '';
}

export function getSculptureThumbnailSignature(sc) {
  if (!sc) return '';
  const cm = sc.customModel || {};
  const voxels = Array.isArray(sc.voxels) ? sc.voxels : [];
  const firstV = voxels[0];
  const lastV = voxels[voxels.length - 1];
  const voxelKey =
    voxels.length > 0
      ? `${voxels.length}:${firstV?.x ?? 0},${firstV?.y ?? 0},${firstV?.color ?? ''}:${lastV?.x ?? 0},${lastV?.y ?? 0},${lastV?.color ?? ''}`
      : '0';
  return [
    sc.id || '',
    sc.currentRev || 1,
    sc.modelType || 'voxel',
    cm.format || '',
    cm.downloadUrl || cm.proxyUrl || sc.modelGlbUrl || '',
    cm.ipfsCid || '',
    voxelKey
  ].join('|');
}

export function getCachedSculptureThumbnail(sc, { preferLive3d = false } = {}) {
  const sig = getSculptureThumbnailSignature(sc);
  const rendered = sig ? thumbCache.get(sig) || '' : '';
  if (preferLive3d && rendered) return rendered;
  const direct = resolveDirectPreviewUrl(sc);
  if (direct) return direct;
  return rendered;
}

function setCachedThumbnail(sig, dataUrl) {
  if (!sig || !dataUrl) return;
  if (thumbCache.size >= MAX_CACHE_ENTRIES) {
    const oldestKey = thumbCache.keys().next().value;
    if (oldestKey) thumbCache.delete(oldestKey);
  }
  thumbCache.set(sig, dataUrl);
}

function shadeHexColor(hexStr, factor = 1) {
  const raw = String(hexStr || '#00f5d4').trim().replace(/^#/, '');
  let r = 0;
  let g = 245;
  let b = 212;
  if (/^[0-9a-f]{6}$/i.test(raw)) {
    r = parseInt(raw.slice(0, 2), 16);
    g = parseInt(raw.slice(2, 4), 16);
    b = parseInt(raw.slice(4, 6), 16);
  } else if (/^[0-9a-f]{3}$/i.test(raw)) {
    r = parseInt(raw[0] + raw[0], 16);
    g = parseInt(raw[1] + raw[1], 16);
    b = parseInt(raw[2] + raw[2], 16);
  }
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n * factor)));
  return `rgb(${clamp(r)}, ${clamp(g)}, ${clamp(b)})`;
}

/**
 * Pure 2D isometric projection of voxel blocks so every voxel sculpture has an immediate,
 * color-accurate thumbnail even before WebGL renders or in non-WebGL environments.
 */
export function projectVoxelsToIsoCubes(
  voxels,
  {
    width = 160,
    height = 120,
    maxCubes = 160,
    yawDeg = 0,
    pitchDeg = 0,
    marginFraction = 0.14,
    spinSafe = false
  } = {}
) {
  if (!Array.isArray(voxels) || voxels.length === 0) return [];
  const step = voxels.length > maxCubes ? Math.ceil(voxels.length / maxCubes) : 1;
  const sampled = [];
  for (let i = 0; i < voxels.length; i += step) {
    const v = voxels[i];
    if (!v) continue;
    const x = Number(v.x);
    const y = Number(v.y);
    const z = Number(v.z);
    if (!Number.isFinite(x) || !Number.isFinite(y) || !Number.isFinite(z)) continue;
    sampled.push({ x, y, z, color: v.color || '#00f5d4' });
  }
  if (sampled.length === 0) return [];

  // Normalize to unit lattice spacing
  let minX = Infinity;
  let maxX = -Infinity;
  let minY = Infinity;
  let maxY = -Infinity;
  let minZ = Infinity;
  let maxZ = -Infinity;
  for (const v of sampled) {
    if (v.x < minX) minX = v.x;
    if (v.x > maxX) maxX = v.x;
    if (v.y < minY) minY = v.y;
    if (v.y > maxY) maxY = v.y;
    if (v.z < minZ) minZ = v.z;
    if (v.z > maxZ) maxZ = v.z;
  }

  const cx = (minX + maxX) / 2;
  const cy = (minY + maxY) / 2;
  const cz = (minZ + maxZ) / 2;

  // Estimate block spacing from smallest non-zero coordinate difference, clamped safely for dense freeform art
  const maxSpan = Math.max(maxX - minX, maxY - minY, maxZ - minZ);
  let gridStep = Infinity;
  for (let i = 0; i < Math.min(sampled.length, 48); i++) {
    for (let j = i + 1; j < Math.min(sampled.length, 48); j++) {
      const dx = Math.abs(sampled[i].x - sampled[j].x);
      const dy = Math.abs(sampled[i].y - sampled[j].y);
      const dz = Math.abs(sampled[i].z - sampled[j].z);
      for (const d of [dx, dy, dz]) {
        if (d > 1e-4 && d < gridStep) gridStep = d;
      }
    }
  }
  const minSaneStep = maxSpan > 0 ? Math.max(0.03, maxSpan / 42) : 0.05;
  if (!Number.isFinite(gridStep) || gridStep <= 0) {
    gridStep = Math.max(0.1, maxSpan / 3 || 0.2);
  } else if (gridStep < minSaneStep) {
    gridStep = minSaneStep;
  }

  const yawRad = ((Number(yawDeg) || 0) * Math.PI) / 180;
  const pitchRad = ((Number(pitchDeg) || 0) * Math.PI) / 180;
  const hasOrbit = Math.abs(yawRad) > 1e-5 || Math.abs(pitchRad) > 1e-5;
  const cosY = Math.cos(yawRad);
  const sinY = Math.sin(yawRad);
  const cosP = Math.cos(pitchRad);
  const sinP = Math.sin(pitchRad);

  const normalized = sampled.map((v) => {
    const ux = (v.x - cx) / gridStep;
    const uy = (v.y - cy) / gridStep;
    const uz = (v.z - cz) / gridStep;
    if (!hasOrbit) {
      return { gx: ux, gy: uy, gz: uz, color: v.color };
    }
    const rx = ux * cosY + uz * sinY;
    const rz1 = -ux * sinY + uz * cosY;
    const ry = uy * cosP - rz1 * sinP;
    const rz = uy * sinP + rz1 * cosP;
    return { gx: rx, gy: ry, gz: rz, color: v.color };
  });

  // Back-to-front painter's sort along isometric view direction (+x, +y, +z closest)
  normalized.sort((a, b) => a.gx + a.gz + a.gy * 0.5 - (b.gx + b.gz + b.gy * 0.5));

  // Project bounds first to scale cleanly inside viewport with padding
  const COS30 = 0.866;
  const SIN30 = 0.5;
  const safeMargin = Math.max(0.05, Math.min(0.35, Number(marginFraction) || 0.14));
  let pMinX = Infinity;
  let pMaxX = -Infinity;
  let pMinY = Infinity;
  let pMaxY = -Infinity;
  if (spinSafe) {
    // Use 360° Y-axis rotational envelope so scale stays rock-steady while spinning and
    // keeps >= marginFraction clear on all 4 sides at every degree of rotation.
    const SQRT2 = Math.SQRT2;
    for (const v of sampled) {
      const ux = (v.x - cx) / gridStep;
      const uy = (v.y - cy) / gridStep;
      const uz = (v.z - cz) / gridStep;
      const rXZ = Math.hypot(ux, uz);
      const maxAbsPx = SQRT2 * rXZ * COS30 + COS30;
      const minPy = -uy - SQRT2 * rXZ * SIN30 - 1.15;
      const maxPy = -uy + SQRT2 * rXZ * SIN30 + 1.15;
      if (-maxAbsPx < pMinX) pMinX = -maxAbsPx;
      if (maxAbsPx > pMaxX) pMaxX = maxAbsPx;
      if (minPy < pMinY) pMinY = minPy;
      if (maxPy > pMaxY) pMaxY = maxPy;
    }
  } else {
    for (const v of normalized) {
      const px = (v.gx - v.gz) * COS30;
      const py = (v.gx + v.gz) * SIN30 - v.gy;
      if (px - COS30 < pMinX) pMinX = px - COS30;
      if (px + COS30 > pMaxX) pMaxX = px + COS30;
      if (py - 1.15 < pMinY) pMinY = py - 1.15;
      if (py + 1.15 > pMaxY) pMaxY = py + 1.15;
    }
  }

  const spanX = Math.max(1.8, pMaxX - pMinX);
  const spanY = Math.max(1.8, pMaxY - pMinY);
  const padX = width * safeMargin;
  const padY = height * safeMargin;
  const unitPx = Math.min((width - padX * 2) / spanX, (height - padY * 2) / spanY, 26);
  const offsetX = width / 2 - ((pMinX + pMaxX) / 2) * unitPx;
  const offsetY = height / 2 - ((pMinY + pMaxY) / 2) * unitPx;

  const halfW = COS30 * 0.52 * unitPx;
  const halfH = SIN30 * 0.52 * unitPx;
  const blockH = 0.54 * unitPx;

  return normalized.map((v) => {
    const sx = offsetX + (v.gx - v.gz) * COS30 * unitPx;
    const sy = offsetY + ((v.gx + v.gz) * SIN30 - v.gy) * unitPx;
    const topPts = [
      [sx, sy - blockH - halfH],
      [sx + halfW, sy - blockH],
      [sx, sy - blockH + halfH],
      [sx - halfW, sy - blockH]
    ];
    const leftPts = [
      [sx - halfW, sy - blockH],
      [sx, sy - blockH + halfH],
      [sx, sy + halfH],
      [sx - halfW, sy]
    ];
    const rightPts = [
      [sx + halfW, sy - blockH],
      [sx, sy - blockH + halfH],
      [sx, sy + halfH],
      [sx + halfW, sy]
    ];
    const fmt = (pts) => pts.map(([x, y]) => `${x.toFixed(1)},${y.toFixed(1)}`).join(' ');
    return {
      top: fmt(topPts),
      left: fmt(leftPts),
      right: fmt(rightPts),
      topFill: shadeHexColor(v.color, 1.12),
      leftFill: shadeHexColor(v.color, 0.82),
      rightFill: shadeHexColor(v.color, 0.64)
    };
  });
}

function getSharedOffscreenContext() {
  cancelIdleDisposeTimer();
  if (webglUnavailable || typeof document === 'undefined') return null;
  if (sharedCtx) return sharedCtx;

  try {
    const canvas = document.createElement('canvas');
    canvas.width = THUMB_WIDTH;
    canvas.height = THUMB_HEIGHT;
    const renderer = new THREE.WebGLRenderer({
      canvas,
      antialias: true,
      alpha: false,
      preserveDrawingBuffer: true
    });
    applyUnifiedRendererSettings(renderer, { isMobile: false, maxDpr: 1 });
    renderer.setSize(THUMB_WIDTH, THUMB_HEIGHT, false);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#0b1222');

    const studioRig = attachUnifiedStudioLighting(scene, renderer, {
      includeEnvironment: true,
      enableShadows: false
    });
    const envRT = studioRig.envRT;

    const camera = new THREE.PerspectiveCamera(40, THUMB_WIDTH / THUMB_HEIGHT, 0.02, 500);
    const maxAnisotropy = renderer.capabilities?.getMaxAnisotropy?.() || 4;

    sharedCtx = { renderer, scene, camera, envRT, maxAnisotropy };
    return sharedCtx;
  } catch {
    webglUnavailable = true;
    return null;
  }
}

async function renderOneThumbnail(
  sc,
  { width = THUMB_WIDTH, height = THUMB_HEIGHT, ogFraming = false } = {}
) {
  const outW = Math.max(128, Math.min(1200, Math.round(Number(width) || THUMB_WIDTH)));
  const outH = Math.max(128, Math.min(1200, Math.round(Number(height) || THUMB_HEIGHT)));
  activeThumbRenderCount += 1;
  cancelIdleDisposeTimer();
  const ctx = getSharedOffscreenContext();
  if (!ctx) {
    activeThumbRenderCount = Math.max(0, activeThumbRenderCount - 1);
    return '';
  }

  const isCustom3d = Boolean(
    (sc.modelType === 'custom-3d' || sc.customModel?.format) && sc.customModel?.format
  );
  const hasVoxels = Array.isArray(sc.voxels) && sc.voxels.length > 0;
  if (!isCustom3d && !hasVoxels) {
    activeThumbRenderCount = Math.max(0, activeThumbRenderCount - 1);
    if (activeThumbRenderCount === 0) scheduleIdleDispose();
    return '';
  }

  let root = null;
  let stageGroup = null;
  const needsResize = outW !== THUMB_WIDTH || outH !== THUMB_HEIGHT;
  try {
    if (needsResize) {
      ctx.renderer.setSize(outW, outH, false);
      ctx.camera.aspect = outW / outH;
    }
    if (isCustom3d) {
      const loaded = await loadCustomModelObject(sc, resolveApiUrl, {
        maxAnisotropy: ctx.maxAnisotropy,
        applyCustomScale: false
      });
      if (!loaded?.object3d) return '';
      enforceCrispTexturesAndShading(loaded.object3d, ctx.maxAnisotropy);
      root = loaded.object3d;
    } else {
      root = buildVoxelGroup(sc.voxels, { simplifyLod: false });
    }

    root.traverse?.((obj) => {
      if (obj?.isInstancedMesh && typeof obj.computeBoundingBox === 'function') {
        obj.computeBoundingBox();
      }
    });
    root.updateMatrixWorld?.(true);

    const box = new THREE.Box3().setFromObject(root);
    if (box.isEmpty()) return '';

    const size = new THREE.Vector3();
    const center = new THREE.Vector3();
    box.getSize(size);
    box.getCenter(center);

    // Center object cleanly at origin and ground its bottom on a subtle studio ring for OG shots
    root.position.sub(center);
    root.updateMatrixWorld?.(true);
    ctx.scene.add(root);

    if (ogFraming) {
      stageGroup = new THREE.Group();
      const baseY = -size.y * 0.5 - Math.max(0.01, size.y * 0.015);
      const discR = Math.max(0.25, Math.hypot(size.x, size.z) * 0.62);
      const shadowGeo = new THREE.CircleGeometry(discR * 0.86, 36);
      shadowGeo.rotateX(-Math.PI / 2);
      const shadowMat = new THREE.MeshBasicMaterial({
        color: 0x020612,
        transparent: true,
        opacity: 0.52,
        depthWrite: false
      });
      const shadowDisc = new THREE.Mesh(shadowGeo, shadowMat);
      shadowDisc.position.y = baseY;
      stageGroup.add(shadowDisc);

      const ringGeo = new THREE.RingGeometry(discR * 0.96, discR * 1.01, 48);
      ringGeo.rotateX(-Math.PI / 2);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x00f5d4,
        transparent: true,
        opacity: 0.36,
        side: THREE.DoubleSide,
        depthWrite: false
      });
      const ringMesh = new THREE.Mesh(ringGeo, ringMat);
      ringMesh.position.y = baseY + 0.002;
      stageGroup.add(ringMesh);
      ctx.scene.add(stageGroup);
    }

    // Choose the best 3/4 hero viewing angle based on the sculpture's real silhouette aspect ratio
    const best = selectBestSculptureCameraAngle({
      sizeX: size.x,
      sizeY: size.y,
      sizeZ: size.z
    });
    const azRad = (best.azimuthDeg * Math.PI) / 180;
    const elRad = (best.elevationDeg * Math.PI) / 180;
    const dir = new THREE.Vector3(
      Math.cos(elRad) * Math.sin(azRad),
      Math.sin(elRad),
      Math.cos(elRad) * Math.cos(azRad)
    ).normalize();
    const fwd = dir.clone().negate();
    const right = new THREE.Vector3(Math.cos(azRad), 0, -Math.sin(azRad)).normalize();
    const up = new THREE.Vector3().crossVectors(right, fwd).normalize();

    const fovRad = (ctx.camera.fov * Math.PI) / 180;
    const aspect = outW / outH;
    const tanHalfV = Math.tan(fovRad * 0.5);
    const tanHalfH = tanHalfV * aspect;

    const hx = size.x * 0.5;
    const hy = size.y * 0.5;
    const hz = size.z * 0.5;
    const corners = [
      new THREE.Vector3(-hx, -hy, -hz),
      new THREE.Vector3(hx, -hy, -hz),
      new THREE.Vector3(hx, -hy, hz),
      new THREE.Vector3(-hx, -hy, hz),
      new THREE.Vector3(-hx, hy, -hz),
      new THREE.Vector3(hx, hy, -hz),
      new THREE.Vector3(hx, hy, hz),
      new THREE.Vector3(-hx, hy, hz)
    ];

    const topFrac = ogFraming ? (OG_SAFE_ZONES.stageTopY + 10) / OG_IMAGE_HEIGHT : 0.04;
    const botFrac = ogFraming ? (OG_IMAGE_HEIGHT - OG_SAFE_ZONES.stageBottomY + 10) / OG_IMAGE_HEIGHT : 0.04;
    const usableHFrac = Math.max(0.42, 1 - topFrac - botFrac);
    const usableWFrac = ogFraming ? 0.78 : 0.92;

    let dist = Math.max(0.24, size.length() * 0.55);
    for (const c of corners) {
      const rx = Math.abs(c.dot(right));
      const ry = Math.abs(c.dot(up));
      const towardCam = c.dot(dir);
      const reqH = towardCam + rx / (tanHalfH * usableWFrac);
      const reqV = towardCam + ry / (tanHalfV * usableHFrac);
      if (reqH > dist) dist = reqH;
      if (reqV > dist) dist = reqV;
    }
    dist *= ogFraming ? 1.1 : 0.96;

    if (ogFraming && typeof ctx.camera.setViewOffset === 'function') {
      const stageMidFrac = (topFrac + (1 - botFrac)) * 0.5;
      const offsetY = (0.5 - stageMidFrac) * outH;
      ctx.camera.setViewOffset(outW, outH, 0, offsetY, outW, outH);
    } else if (typeof ctx.camera.clearViewOffset === 'function') {
      ctx.camera.clearViewOffset();
    }

    ctx.camera.position.copy(dir.multiplyScalar(dist));
    ctx.camera.near = Math.max(0.01, dist * 0.02);
    ctx.camera.far = Math.max(100, dist * 10);
    ctx.camera.lookAt(0, 0, 0);
    ctx.camera.updateProjectionMatrix();

    ctx.renderer.setRenderTarget?.(null);
    ctx.renderer.setViewport?.(0, 0, outW, outH);
    ctx.renderer.setScissorTest?.(false);
    ctx.renderer.render(ctx.scene, ctx.camera);
    const dataUrl = ctx.renderer.domElement.toDataURL('image/png');
    return dataUrl && dataUrl.startsWith('data:image/') ? dataUrl : '';
  } catch {
    return '';
  } finally {
    if (typeof ctx.camera?.clearViewOffset === 'function') {
      ctx.camera.clearViewOffset();
    }
    if (needsResize) {
      ctx.renderer.setSize(THUMB_WIDTH, THUMB_HEIGHT, false);
      ctx.camera.aspect = THUMB_WIDTH / THUMB_HEIGHT;
      ctx.camera.updateProjectionMatrix();
    }
    if (stageGroup) {
      ctx.scene.remove(stageGroup);
      disposeObject3D(stageGroup);
    }
    if (root) {
      ctx.scene.remove(root);
      disposeObject3D(root);
    }
    activeThumbRenderCount = Math.max(0, activeThumbRenderCount - 1);
    if (activeThumbRenderCount === 0) {
      scheduleIdleDispose();
    }
  }
}

/**
 * Renders a native high-resolution widescreen (default 1200x630) 3D studio snapshot of a
 * sculpture (GLB or voxel) for Open Graph social cards so Signal, X & iMessage previews stay
 * razor-sharp with best-angled full-body framing inside the unobstructed X.com safe-zone.
 */
export function renderSculptureOgSnapshot(sc, { width = 1200, height = 630 } = {}) {
  if (!sc || !hasLive3dThumbnailGeometry(sc)) return Promise.resolve('');
  const promise = renderChain
    .then(() => renderOneThumbnail(sc, { width, height, ogFraming: true }))
    .catch(() => '');
  renderChain = promise.then(
    () => {},
    () => {}
  );
  return promise;
}

/**
 * Renders (and caches) a crisp 3D thumbnail image for any SPRAY.LAND sculpture using one shared
 * offscreen WebGL context queued sequentially so scrolling large galleries never exhausts GPU contexts.
 */
export function renderSculptureThumbnail(sc, { preferLive3d = false } = {}) {
  const sig = getSculptureThumbnailSignature(sc);
  if (!sig) return Promise.resolve('');

  const cachedRendered = thumbCache.get(sig);
  if (cachedRendered) return Promise.resolve(cachedRendered);

  if (!preferLive3d || !hasLive3dThumbnailGeometry(sc)) {
    const direct = resolveDirectPreviewUrl(sc);
    if (direct) return Promise.resolve(direct);
  }

  if (inflightBySig.has(sig)) return inflightBySig.get(sig);

  const promise = renderChain
    .then(() => renderOneThumbnail(sc))
    .then((dataUrl) => {
      if (dataUrl) setCachedThumbnail(sig, dataUrl);
      return dataUrl;
    })
    .catch(() => '')
    .finally(() => {
      inflightBySig.delete(sig);
    });

  renderChain = promise.then(
    () => {},
    () => {}
  );
  inflightBySig.set(sig, promise);
  return promise;
}
