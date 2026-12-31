import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { DRACOLoader } from 'three/examples/jsm/loaders/DRACOLoader.js';
import { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { OBJLoader } from 'three/examples/jsm/loaders/OBJLoader.js';
import { STLLoader } from 'three/examples/jsm/loaders/STLLoader.js';
import { PLYLoader } from 'three/examples/jsm/loaders/PLYLoader.js';
import { MeshoptDecoder } from 'three/examples/jsm/libs/meshopt_decoder.module.js';
import { expandCatalogAssetFetchUrls } from '../../../shared/catalogAssetUrls.mjs';
import { haversineMeters } from '../../../shared/chatPolicy.mjs';
import { computeLegacyAutoFitCompensation } from '../../../shared/model3d.mjs';
import { extractSculptureScale } from '../../../shared/sculpturePlacement.mjs';
import { disposeObject3D } from '../components/VoxelEngine3D.js';
import { getStoredToken } from './api.js';
import { normalizeMaterialContinuity } from './modelRenderContinuity.js';
import { isConstrainedMobileGpu, resolveMobileArCustomModelBudget } from './mobileGpuBudget.js';

// 1x1 opaque white PNG used when legacy GLB/GLTF models reference un-embedded relative
// external image files (e.g. `Textures/colormap.png`) against a single-asset model endpoint
// that cannot host loose sibling files — prevents 404 console spam and preserves baseColorFactor.
export const FALLBACK_WHITE_TEXTURE_DATA_URL =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8/5+hHgAHggJ/PchI7wAAAABJRU5ErkJggg==';

const SINGLE_ASSET_MODEL_BASE_RE =
  /\/api\/sculptures\/[^/]+\/$|\/api\/media\/|\/api\/ipfs\/|\/api\/staged-blobs\/|\/ipfs\/[^/]+\/$/i;
const RASTER_TEXTURE_EXT_RE = /\.(?:png|jpe?g|webp|bmp|gif|avif)(?:[?#].*)?$/i;

/**
 * Rewrites unresolvable relative external raster texture URIs inside standalone GLB/GLTF
 * archives (such as `Textures/colormap.png` under `/api/sculptures/<id>/`) to a neutral
 * 1x1 white PNG data URI so Three.js loads cleanly without 404 network errors.
 */
export function resolveSafeGltfResourceUrl(rawUrl, basePath = '') {
  const s = String(rawUrl || '').trim();
  if (!s) return s;
  if (/^(?:data:|blob:)/i.test(s)) return s;
  if (!RASTER_TEXTURE_EXT_RE.test(s)) return s;

  const cleanBase = String(basePath || '').trim();
  const isSingleAssetBase = !cleanBase || SINGLE_ASSET_MODEL_BASE_RE.test(cleanBase);
  if (!isSingleAssetBase) return s;

  // Bare relative URI (e.g. `Textures/colormap.png` or `./colormap.png`)
  if (!/^(?:https?:)?\/\//i.test(s) && !s.startsWith('/')) {
    return FALLBACK_WHITE_TEXTURE_DATA_URL;
  }
  // GLTFLoader pre-joins `basePath + relativeUri` before invoking URLModifier
  if (cleanBase && s.startsWith(cleanBase)) {
    const tail = s.slice(cleanBase.length);
    if (tail && !/^model(?:\.glb)?(?:[?#]|$)/i.test(tail)) {
      return FALLBACK_WHITE_TEXTURE_DATA_URL;
    }
  }
  return s;
}

/**
 * Reusable priority-ordered bounded concurrent task queue for 3D model loading
 * (e.g. capping simultaneous Mobile AR GLB fetches so dense plazas never saturate
 * mobile bandwidth or exhaust WebGL memory).
 */
export function createPriorityModelLoadQueue({ concurrency = 3 } = {}) {
  const maxActive = Math.max(1, Math.floor(Number(concurrency) || 3));
  let activeCount = 0;
  let seqCounter = 0;
  let disposed = false;
  /** @type {Array<{ key: string, priorityTier: number, distanceMeters: number, seq: number, cancelled: boolean, run: () => Promise<any> }>} */
  const pending = [];

  function sortPending() {
    if (pending.length <= 1) return;
    pending.sort((a, b) => {
      if (a.priorityTier !== b.priorityTier) return a.priorityTier - b.priorityTier;
      const aDist = Number.isFinite(a.distanceMeters) ? a.distanceMeters : Number.POSITIVE_INFINITY;
      const bDist = Number.isFinite(b.distanceMeters) ? b.distanceMeters : Number.POSITIVE_INFINITY;
      if (Math.abs(aDist - bDist) > 0.01) return aDist - bDist;
      return a.seq - b.seq;
    });
  }

  function drain() {
    sortPending();
    while (!disposed && activeCount < maxActive && pending.length > 0) {
      const task = pending.shift();
      if (!task || task.cancelled) continue;
      activeCount += 1;
      Promise.resolve()
        .then(() => task.run())
        .catch(() => {})
        .finally(() => {
          activeCount = Math.max(0, activeCount - 1);
          drain();
        });
    }
  }

  return {
    enqueue({ key = '', priorityTier = 1, distanceMeters = Number.POSITIVE_INFINITY, run }) {
      if (disposed || typeof run !== 'function') return;
      const cleanKey = String(key || '');
      if (cleanKey) {
        for (let i = pending.length - 1; i >= 0; i -= 1) {
          if (pending[i].key === cleanKey) {
            pending[i].cancelled = true;
            pending.splice(i, 1);
          }
        }
      }
      seqCounter += 1;
      pending.push({
        key: cleanKey,
        priorityTier: Number(priorityTier ?? 1),
        distanceMeters: Number(distanceMeters),
        seq: seqCounter,
        cancelled: false,
        run
      });
      drain();
    },
    cancel(key) {
      const cleanKey = String(key || '');
      if (!cleanKey) return false;
      let removed = false;
      for (let i = pending.length - 1; i >= 0; i -= 1) {
        if (pending[i].key === cleanKey) {
          pending[i].cancelled = true;
          pending.splice(i, 1);
          removed = true;
        }
      }
      return removed;
    },
    clear() {
      for (const task of pending) {
        task.cancelled = true;
      }
      pending.length = 0;
    },
    dispose() {
      disposed = true;
      for (const task of pending) {
        task.cancelled = true;
      }
      pending.length = 0;
    },
    getStats() {
      return {
        activeCount,
        queuedCount: pending.length,
        concurrency: maxActive
      };
    }
  };
}

let sharedDracoLoader = null;
function getSharedDracoLoader() {
  if (!sharedDracoLoader) {
    sharedDracoLoader = new DRACOLoader();
    const baseUrl = import.meta.env?.BASE_URL || '/';
    sharedDracoLoader.setDecoderPath(
      `${baseUrl.endsWith('/') ? baseUrl : `${baseUrl}/`}draco/gltf/`
    );
  }
  return sharedDracoLoader;
}

let sharedKtx2Loader = null;
let ktx2SupportDetected = false;
export function registerKtx2Renderer(renderer) {
  if (!renderer || ktx2SupportDetected) return;
  try {
    if (!sharedKtx2Loader) {
      sharedKtx2Loader = new KTX2Loader();
      sharedKtx2Loader.setTranscoderPath(
        'https://cdn.jsdelivr.net/gh/pmndrs/drei-assets@master/basis/'
      );
    }
    sharedKtx2Loader.detectSupport(renderer);
    ktx2SupportDetected = true;
  } catch {
    // KTX2 optional when WebGL context lacks extensions or in jsdom
  }
}

function getSharedKtx2Loader() {
  if (sharedKtx2Loader && ktx2SupportDetected) return sharedKtx2Loader;
  if (typeof document === 'undefined') return null;
  try {
    if (!sharedKtx2Loader) {
      sharedKtx2Loader = new KTX2Loader();
      sharedKtx2Loader.setTranscoderPath(
        'https://cdn.jsdelivr.net/gh/pmndrs/drei-assets@master/basis/'
      );
    }
    if (!ktx2SupportDetected) {
      const probeCanvas = document.createElement('canvas');
      probeCanvas.width = 1;
      probeCanvas.height = 1;
      const gl = probeCanvas.getContext('webgl2') || probeCanvas.getContext('webgl');
      if (gl) {
        try {
          const fakeRenderer = {
            capabilities: {
              isWebGL2:
                typeof WebGL2RenderingContext !== 'undefined' &&
                gl instanceof WebGL2RenderingContext
            },
            extensions: {
              has: (ext) => Boolean(gl.getExtension(ext))
            }
          };
          sharedKtx2Loader.detectSupport(fakeRenderer);
          ktx2SupportDetected = true;
        } finally {
          // Immediately free the temporary probe context so iOS Safari never loses a precious WebGL slot
          try {
            gl.getExtension('WEBGL_lose_context')?.loseContext?.();
          } catch {
            // ignore context release errors
          }
          probeCanvas.width = 0;
          probeCanvas.height = 0;
        }
      }
    }
    return ktx2SupportDetected ? sharedKtx2Loader : null;
  } catch {
    return null;
  }
}

/**
 * Ensures every texture & geometry on a loaded 3D model uses smooth linear + anisotropic
 * filtering, sRGB color space continuity, and valid vertex normals across all devices.
 */
export function enforceCrispTexturesAndShading(root, maxAnisotropy = 8) {
  return normalizeMaterialContinuity(root, { maxAnisotropy });
}

const SHARED_TEXTURE_KEYS = [
  'alphaMap',
  'aoMap',
  'bumpMap',
  'clearcoatMap',
  'clearcoatNormalMap',
  'clearcoatRoughnessMap',
  'displacementMap',
  'emissiveMap',
  'gradientMap',
  'iridescenceMap',
  'iridescenceThicknessMap',
  'lightMap',
  'map',
  'metalnessMap',
  'normalMap',
  'roughnessMap',
  'sheenColorMap',
  'sheenRoughnessMap',
  'specularColorMap',
  'specularIntensityMap',
  'specularMap',
  'thicknessMap',
  'transmissionMap',
  'anisotropyMap'
];

// Bounded ref-counted GPU asset template cache so duplicate high-poly GLB/OBJ/STL/PLY models
// (e.g. multiple 80k-triangle SEBUH monuments across adjacent parcels in downtown Chico) share
// the exact same GPU BufferGeometries & PBR Textures while keeping independent per-instance
// transforms, scales, proximity opacity, and atmospheric haze tint.
export const SHARED_GPU_ASSET_MAX_DESKTOP = 12;
export const SHARED_GPU_ASSET_MAX_MOBILE = 8;
/** @type {Map<string, { assetKey: string, templateRoot: THREE.Object3D, initialBox: THREE.Box3, refCount: number, lastAccessAt: number, byteLength: number, vertexCount: number, clonesServed: number }>} */
const sharedGpuAssetCache = new Map();

/**
 * Computes a fast deterministic 64-bit dual-FNV-1a content fingerprint over raw 3D model bytes
 * so duplicate assets served from different `/api/sculptures/<id>/model` URLs automatically share
 * a single parsed GPU geometry & texture allocation.
 */
export function computeArrayBufferContentKey(bytesOrBuf, format = 'glb') {
  const buf = toArrayBuffer(bytesOrBuf);
  const byteLength = buf.byteLength;
  const view = new Uint8Array(buf);
  let h1 = 0x811c9dc5;
  let h2 = 0x050c5d1f;
  const u32Count = Math.floor(byteLength / 4);
  if (u32Count > 0) {
    const words = new Uint32Array(buf, 0, u32Count);
    for (let i = 0; i < u32Count; i += 1) {
      const w = words[i];
      h1 ^= w;
      h1 = Math.imul(h1, 0x01000193);
      h2 ^= (w >>> 16) | ((w & 0xffff) << 16);
      h2 = Math.imul(h2, 0x01000193);
    }
  }
  for (let i = u32Count * 4; i < byteLength; i += 1) {
    h1 ^= view[i];
    h1 = Math.imul(h1, 0x01000193);
    h2 ^= view[i] ^ 0xa5;
    h2 = Math.imul(h2, 0x01000193);
  }
  const cleanFmt = String(format || 'glb').trim().toLowerCase() || 'glb';
  return `${cleanFmt}:${byteLength}:${(h1 >>> 0).toString(36)}_${(h2 >>> 0).toString(36)}`;
}

function hasSkinnedMeshNode(root) {
  let found = false;
  root?.traverse?.((obj) => {
    if (obj?.isSkinnedMesh) found = true;
  });
  return found;
}

function markSharedGpuResources(root, assetKey, sharedFlag) {
  let vertexCount = 0;
  const seenGeos = new Set();
  root?.traverse?.((obj) => {
    const geo = obj.geometry;
    if (geo && !seenGeos.has(geo)) {
      seenGeos.add(geo);
      geo.userData = geo.userData || {};
      if (sharedFlag) {
        geo.userData.__sharedGeometry = true;
        geo.userData._sharedGpuAssetKey = assetKey;
      } else {
        delete geo.userData.__sharedGeometry;
        delete geo.userData._sharedGpuAssetKey;
      }
      vertexCount += Number(geo.attributes?.position?.count || 0);
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      if (!m) continue;
      for (const k of SHARED_TEXTURE_KEYS) {
        const tex = m[k];
        if (tex && tex.isTexture) {
          tex.userData = tex.userData || {};
          if (sharedFlag) {
            tex.userData.__sharedTexture = true;
            tex.userData._sharedGpuAssetKey = assetKey;
          } else {
            delete tex.userData.__sharedTexture;
            delete tex.userData._sharedGpuAssetKey;
          }
        }
      }
    }
  });
  return vertexCount;
}

function cloneMaterialPreservingSharedTextures(mat) {
  if (!mat || typeof mat.clone !== 'function') return mat;
  return mat.clone();
}

function cloneSharedTemplateHierarchy(templateRoot) {
  const cloned = templateRoot.clone(true);
  cloned.traverse((obj) => {
    if (!obj.material) return;
    if (Array.isArray(obj.material)) {
      obj.material = obj.material.map(cloneMaterialPreservingSharedTextures);
    } else {
      obj.material = cloneMaterialPreservingSharedTextures(obj.material);
    }
  });
  return cloned;
}

function destroySharedGpuCacheEntry(entry) {
  if (!entry?.templateRoot) return;
  markSharedGpuResources(entry.templateRoot, entry.assetKey, false);
  disposeObject3D(entry.templateRoot);
}

function getSharedGpuAssetCacheLimit() {
  return isConstrainedMobileGpu() ? SHARED_GPU_ASSET_MAX_MOBILE : SHARED_GPU_ASSET_MAX_DESKTOP;
}

function pruneIdleSharedGpuAssets(maxKeep = getSharedGpuAssetCacheLimit()) {
  let evicted = 0;
  for (const [key, entry] of Array.from(sharedGpuAssetCache.entries())) {
    if (sharedGpuAssetCache.size <= maxKeep) break;
    if (entry.refCount <= 0) {
      sharedGpuAssetCache.delete(key);
      destroySharedGpuCacheEntry(entry);
      evicted += 1;
    }
  }
  return evicted;
}

function releaseSharedGpuAssetRef(assetKey) {
  const entry = sharedGpuAssetCache.get(assetKey);
  if (!entry) return;
  entry.refCount = Math.max(0, entry.refCount - 1);
  entry.lastAccessAt = Date.now();
  if (entry.refCount === 0 && sharedGpuAssetCache.size > getSharedGpuAssetCacheLimit()) {
    pruneIdleSharedGpuAssets();
  }
}

export function evictIdleSharedModelAssets({ keepKeys = null } = {}) {
  const keepSet =
    keepKeys instanceof Set ? keepKeys : Array.isArray(keepKeys) ? new Set(keepKeys) : null;
  let evicted = 0;
  for (const [key, entry] of Array.from(sharedGpuAssetCache.entries())) {
    if (keepSet && keepSet.has(key)) continue;
    if (entry.refCount <= 0) {
      sharedGpuAssetCache.delete(key);
      destroySharedGpuCacheEntry(entry);
      evicted += 1;
    }
  }
  return evicted;
}

export function clearSharedModelAssetCache() {
  for (const entry of sharedGpuAssetCache.values()) {
    destroySharedGpuCacheEntry(entry);
  }
  sharedGpuAssetCache.clear();
}

export function getSharedModelAssetCacheStats() {
  let activeRefs = 0;
  let totalClonesServed = 0;
  let totalVertices = 0;
  for (const entry of sharedGpuAssetCache.values()) {
    activeRefs += entry.refCount;
    totalClonesServed += entry.clonesServed;
    totalVertices += entry.vertexCount;
  }
  return {
    entries: sharedGpuAssetCache.size,
    activeRefs,
    totalClonesServed,
    totalVertices,
    maxEntries: getSharedGpuAssetCacheLimit()
  };
}

function normalizeLoadedObject(
  root,
  customModel = {},
  {
    maxAnisotropy = 8,
    applyCustomScale = true,
    meshStats = null,
    precomputedInitialBox = null,
    skipMaterialContinuity = false
  } = {}
) {
  const wrapper = new THREE.Group();
  wrapper.add(root);

  const initialBox =
    precomputedInitialBox && !precomputedInitialBox.isEmpty()
      ? precomputedInitialBox.clone()
      : new THREE.Box3().setFromObject(wrapper);
  const size = new THREE.Vector3();
  const center = new THREE.Vector3();
  if (!initialBox.isEmpty()) {
    initialBox.getSize(size);
    initialBox.getCenter(center);
  } else {
    size.set(1, 1, 1);
    center.set(0, 0.5, 0);
  }

  // Compensate ONLY legacy pre-1:1 DB records calibrated under old 1.4m autoFit; new models stay strictly 1:1
  const legacyFactor = computeLegacyAutoFitCompensation(meshStats, size);
  const userScale =
    applyCustomScale && Number.isFinite(Number(customModel?.scale)) && Number(customModel.scale) > 0
      ? Number(customModel.scale)
      : 1;
  const finalScale = legacyFactor * userScale;

  root.scale.multiplyScalar(finalScale);
  const minY = Number.isFinite(initialBox.min.y) ? initialBox.min.y : 0;
  root.position.set(-center.x * finalScale, -minY * finalScale, -center.z * finalScale);

  if (Number.isFinite(Number(customModel?.rotationY)) && Number(customModel.rotationY) !== 0) {
    wrapper.rotation.y = Number(customModel.rotationY);
  }

  const { maxShadowCastVertices } = resolveMobileArCustomModelBudget();
  wrapper.traverse((obj) => {
    if (obj.isMesh) {
      const vertCount = Number(obj.geometry?.attributes?.position?.count || 0);
      obj.castShadow = !Number.isFinite(maxShadowCastVertices) || vertCount <= maxShadowCastVertices;
      obj.receiveShadow = true;
    }
  });

  if (!skipMaterialContinuity) {
    enforceCrispTexturesAndShading(wrapper, maxAnisotropy);
  }

  const bounds = new THREE.Box3().setFromObject(wrapper);
  const finalSize = new THREE.Vector3();
  if (!bounds.isEmpty()) {
    bounds.getSize(finalSize);
  } else {
    finalSize.copy(size).multiplyScalar(finalScale);
  }
  const invUserScale = userScale > 0 ? 1 / userScale : 1;
  const baseSize = {
    width: Math.max(0.01, Math.round(finalSize.x * invUserScale * 10000) / 10000),
    height: Math.max(0.01, Math.round(finalSize.y * invUserScale * 10000) / 10000),
    depth: Math.max(0.01, Math.round(finalSize.z * invUserScale * 10000) / 10000)
  };
  return { object3d: wrapper, bounds, baseSize };
}

function toArrayBuffer(bytesOrBuf) {
  if (bytesOrBuf instanceof ArrayBuffer) return bytesOrBuf;
  if (ArrayBuffer.isView(bytesOrBuf)) {
    return bytesOrBuf.buffer.slice(
      bytesOrBuf.byteOffset,
      bytesOrBuf.byteOffset + bytesOrBuf.byteLength
    );
  }
  throw new Error('Invalid 3D model binary buffer.');
}

function isDefaultUntexturedObjMat(mat) {
  if (!mat) return true;
  const hasMap = Boolean(mat.map || mat.normalMap || mat.roughnessMap || mat.metalnessMap);
  if (hasMap) return false;
  // OBJLoader creates a plain unnamed white MeshPhongMaterial when no MTL is present
  return mat.isMeshPhongMaterial && (!mat.name || mat.name === '');
}

/**
 * Pure format parser supporting ALL 5 SPRAY.LAND 3D formats:
 * - `.glb` (Binary glTF 2.0, including Draco & Meshopt)
 * - `.gltf` (Self-contained JSON glTF 2.0)
 * - `.obj` (Wavefront OBJ — supports vertex colors, upgrades default Phong to PBR, double-sided)
 * - `.stl` (ASCII & Binary STL — honors binary per-facet RGB colors, double-sided)
 * - `.ply` (ASCII & Binary PLY — supports BOTH triangle meshes AND vertex-only point clouds)
 */
export async function parseCustomModelBytes(
  bytesOrBuf,
  formatRaw,
  customModel = {},
  {
    maxAnisotropy = 8,
    applyCustomScale = true,
    basePath = '',
    meshStats = null,
    shareGpuGeometry = true
  } = {}
) {
  const format = String(formatRaw || customModel?.format || '').trim().toLowerCase();
  const arrayBuffer = toArrayBuffer(bytesOrBuf);
  const byteView = new Uint8Array(arrayBuffer);
  if (byteView.length === 0) {
    throw new Error(`Empty .${format || '3d'} model payload.`);
  }

  // Fast shared GPU geometry + texture hit path: duplicate high-poly models (e.g. multiple
  // 80k-triangle monuments across nearby lands) clone only the lightweight scene hierarchy +
  // material shells and reuse the exact same BufferGeometries and PBR Textures in GPU VRAM.
  const assetKey = shareGpuGeometry ? computeArrayBufferContentKey(arrayBuffer, format) : '';
  if (assetKey) {
    const cachedTemplate = sharedGpuAssetCache.get(assetKey);
    if (cachedTemplate) {
      cachedTemplate.refCount += 1;
      cachedTemplate.clonesServed += 1;
      cachedTemplate.lastAccessAt = Date.now();
      // Refresh LRU order
      sharedGpuAssetCache.delete(assetKey);
      sharedGpuAssetCache.set(assetKey, cachedTemplate);
      const clonedRoot = cloneSharedTemplateHierarchy(cachedTemplate.templateRoot);
      const normalized = normalizeLoadedObject(clonedRoot, customModel, {
        maxAnisotropy,
        applyCustomScale,
        meshStats,
        precomputedInitialBox: cachedTemplate.initialBox,
        skipMaterialContinuity: true
      });
      normalized.object3d.userData._sharedGpuAssetKey = assetKey;
      normalized.object3d.userData._releaseSharedGpuAsset = () => releaseSharedGpuAssetRef(assetKey);
      return normalized;
    }
  }

  let root;
  if (format === 'glb' || format === 'gltf') {
    const loadingManager = new THREE.LoadingManager();
    loadingManager.setURLModifier((resUrl) => resolveSafeGltfResourceUrl(resUrl, basePath));
    const loader = new GLTFLoader(loadingManager);
    try {
      loader.setDRACOLoader(getSharedDracoLoader());
    } catch {
      // Draco optional in non-browser unit environments
    }
    try {
      const ktx2 = getSharedKtx2Loader();
      if (ktx2) loader.setKTX2Loader(ktx2);
    } catch {
      // KTX2 optional
    }
    loader.setMeshoptDecoder(MeshoptDecoder);

    const isGlbMagic =
      byteView.length >= 4 &&
      byteView[0] === 0x67 &&
      byteView[1] === 0x6c &&
      byteView[2] === 0x54 &&
      byteView[3] === 0x46;

    const payload =
      format === 'glb' || isGlbMagic
        ? arrayBuffer
        : new TextDecoder('utf-8').decode(byteView);
    const gltf = await loader.parseAsync(payload, basePath);
    root = gltf.scene || (gltf.scenes && gltf.scenes[0]) || new THREE.Group();
  } else if (format === 'obj') {
    const text = new TextDecoder('utf-8').decode(byteView);
    const loader = new OBJLoader();
    root = loader.parse(text);
    root.traverse((obj) => {
      if (!obj.isMesh) return;
      if (obj.geometry && !obj.geometry.attributes?.normal) {
        obj.geometry.computeVertexNormals();
      }
      const hasVertexColors = Boolean(obj.geometry?.attributes?.color);
      const mats = Array.isArray(obj.material) ? obj.material : [obj.material];
      const upgraded = mats.map((m) =>
        isDefaultUntexturedObjMat(m)
          ? new THREE.MeshStandardMaterial({
              color: hasVertexColors ? 0xffffff : 0x56f5e0,
              vertexColors: hasVertexColors,
              roughness: 0.34,
              metalness: 0.22,
              side: THREE.DoubleSide
            })
          : m
      );
      obj.material = upgraded.length === 1 ? upgraded[0] : upgraded;
    });
  } else if (format === 'stl') {
    const loader = new STLLoader();
    const geo = loader.parse(arrayBuffer);
    geo.computeVertexNormals();
    const hasVertexColors = Boolean(geo.attributes?.color);
    const mat = new THREE.MeshStandardMaterial({
      color: hasVertexColors ? 0xffffff : 0x70f8ff,
      vertexColors: hasVertexColors,
      roughness: 0.28,
      metalness: 0.32,
      side: THREE.DoubleSide
    });
    root = new THREE.Mesh(geo, mat);
  } else if (format === 'ply') {
    const loader = new PLYLoader();
    const geo = loader.parse(arrayBuffer);
    const hasVertexColors = Boolean(geo.attributes?.color);
    const hasIndexedFaces = Boolean(geo.index && geo.index.count >= 3);
    // Check header for face element to distinguish non-indexed triangle meshes from vertex-only point clouds
    const headerHead = new TextDecoder('utf-8', { fatal: false }).decode(
      byteView.subarray(0, Math.min(byteView.length, 1024))
    );
    const declaredFaces = /element\s+face\s+[1-9]\d*/i.test(headerHead);

    if (hasIndexedFaces || declaredFaces) {
      if (!geo.attributes?.normal) geo.computeVertexNormals();
      const mat = new THREE.MeshStandardMaterial({
        color: hasVertexColors ? 0xffffff : 0xffd166,
        vertexColors: hasVertexColors,
        roughness: 0.34,
        metalness: 0.22,
        side: THREE.DoubleSide
      });
      root = new THREE.Mesh(geo, mat);
    } else {
      // Vertex-only PLY point cloud: render as crisp sized points instead of an invisible 0-face Mesh
      geo.computeBoundingBox();
      const span = new THREE.Vector3();
      if (geo.boundingBox && !geo.boundingBox.isEmpty()) {
        geo.boundingBox.getSize(span);
      }
      const maxSpan = Math.max(span.x, span.y, span.z, 0.5);
      const ptMat = new THREE.PointsMaterial({
        color: hasVertexColors ? 0xffffff : 0xffd166,
        vertexColors: hasVertexColors,
        size: Math.max(0.02, Math.min(0.08, maxSpan * 0.025)),
        sizeAttenuation: true
      });
      root = new THREE.Points(geo, ptMat);
    }
  } else {
    throw new Error(`Unsupported 3D model format: ${format}`);
  }

  if (assetKey && !hasSkinnedMeshNode(root)) {
    enforceCrispTexturesAndShading(root, maxAnisotropy);
    const initialBox = new THREE.Box3().setFromObject(root);
    const vertexCount = markSharedGpuResources(root, assetKey, true);
    const cacheEntry = {
      assetKey,
      templateRoot: root,
      initialBox,
      refCount: 1,
      lastAccessAt: Date.now(),
      byteLength: arrayBuffer.byteLength,
      vertexCount,
      clonesServed: 1
    };
    sharedGpuAssetCache.set(assetKey, cacheEntry);
    pruneIdleSharedGpuAssets();
    const clonedRoot = cloneSharedTemplateHierarchy(root);
    const normalized = normalizeLoadedObject(clonedRoot, customModel, {
      maxAnisotropy,
      applyCustomScale,
      meshStats,
      precomputedInitialBox: initialBox,
      skipMaterialContinuity: true
    });
    normalized.object3d.userData._sharedGpuAssetKey = assetKey;
    normalized.object3d.userData._releaseSharedGpuAsset = () => releaseSharedGpuAssetRef(assetKey);
    return normalized;
  }

  return normalizeLoadedObject(root, customModel, { maxAnisotropy, applyCustomScale, meshStats });
}

function decodeBase64ToArrayBuffer(rawBase64) {
  const clean = String(rawBase64 || '')
    .trim()
    .replace(/^data:[^;]+;base64,/i, '')
    .replace(/\s+/g, '');
  if (!clean) return null;
  if (typeof globalThis.atob === 'function') {
    const binary = globalThis.atob(clean);
    const bytes = new Uint8Array(binary.length);
    for (let i = 0; i < binary.length; i++) {
      bytes[i] = binary.charCodeAt(i);
    }
    return bytes.buffer;
  }
  if (typeof globalThis.Buffer === 'function') {
    const buf = globalThis.Buffer.from(clean, 'base64');
    return buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength);
  }
  return null;
}

// Bounded session ArrayBuffer cache + ref-counted abortable in-flight deduplication so
// switching between nearby lands, 3D maps, plot showcase, detail viewer, and Mobile AR is
// instant without re-downloading GLBs, while moving far away or panning past immediately
// cancels stale downloads and evicts distant ArrayBuffers from browser memory.
export const MODEL_BUFFER_CACHE_MAX_ENTRIES = 24;
export const MODEL_BUFFER_CACHE_MAX_BYTES = 32 * 1024 * 1024;
export const MODEL_FETCH_TIMEOUT_MS = 18000;
const modelBufferCache = new Map();
/** @type {Map<string, { promise: Promise<{ arrayBuffer: ArrayBuffer, resolvedUrl: string }>, controller: AbortController, activeWaiters: number }>} */
const modelBufferInFlight = new Map();
let modelBufferCacheBytes = 0;

function createAbortError(message = 'Model load aborted') {
  const err = new Error(message);
  err.name = 'AbortError';
  return err;
}

export function isModelAbortError(err) {
  return Boolean(err && (err.name === 'AbortError' || err.code === 'ABORT_ERR'));
}

function buildModelCacheKey(sculpture, resolveUrlFn = (u) => u) {
  const cm = sculpture?.customModel || {};
  const primaryRaw = cm.downloadUrl || cm.modelUrl || sculpture?.modelGlbUrl || '';
  const primaryUrl = primaryRaw ? resolveUrlFn(primaryRaw) : '';
  const proxyRaw = cm.proxyUrl || '';
  const proxyUrl = proxyRaw ? resolveUrlFn(proxyRaw) : '';
  const cid = String(cm.ipfsCid || sculpture?.ipfs?.modelCid || '').trim();
  const key = [
    sculpture?.id || '',
    sculpture?.currentRev || 1,
    cid,
    primaryUrl || proxyUrl
  ].join('|');
  return { key: primaryUrl || proxyUrl || cid ? key : '', primaryUrl, proxyUrl, cid };
}

function readCachedModelBuffer(cacheKey, meta = null) {
  const hit = modelBufferCache.get(cacheKey);
  if (!hit) return null;
  // Refresh spatial coordinates if newly supplied and refresh LRU order
  if (meta) {
    if (Number.isFinite(meta.lat) && Number.isFinite(meta.lng)) {
      hit.lat = meta.lat;
      hit.lng = meta.lng;
    }
    if (meta.parcelId) hit.parcelId = meta.parcelId;
  }
  hit.lastAccessAt = Date.now();
  modelBufferCache.delete(cacheKey);
  modelBufferCache.set(cacheKey, hit);
  // Return a fresh copy so GLTF/Draco worker transfers cannot detach the cached buffer
  return {
    arrayBuffer: hit.arrayBuffer.slice(0),
    resolvedUrl: hit.resolvedUrl
  };
}

function getEffectiveBufferCacheLimits() {
  const budget = resolveMobileArCustomModelBudget();
  return {
    maxEntries: Math.min(MODEL_BUFFER_CACHE_MAX_ENTRIES, budget.maxBufferCacheEntries),
    maxBytes: Math.min(MODEL_BUFFER_CACHE_MAX_BYTES, budget.maxBufferCacheBytes)
  };
}

function writeCachedModelBuffer(cacheKey, arrayBuffer, resolvedUrl, meta = null) {
  if (!cacheKey || !arrayBuffer || arrayBuffer.byteLength <= 0) return;
  const { maxEntries, maxBytes } = getEffectiveBufferCacheLimits();
  if (arrayBuffer.byteLength > maxBytes / 2) return;
  if (modelBufferCache.has(cacheKey)) {
    modelBufferCacheBytes -= modelBufferCache.get(cacheKey).arrayBuffer.byteLength;
    modelBufferCache.delete(cacheKey);
  }
  while (
    modelBufferCache.size >= maxEntries ||
    modelBufferCacheBytes + arrayBuffer.byteLength > maxBytes
  ) {
    const oldestKey = modelBufferCache.keys().next().value;
    if (!oldestKey) break;
    const oldest = modelBufferCache.get(oldestKey);
    modelBufferCacheBytes = Math.max(0, modelBufferCacheBytes - (oldest?.arrayBuffer?.byteLength || 0));
    modelBufferCache.delete(oldestKey);
  }
  const stored = arrayBuffer.slice(0);
  const lat = Number(meta?.lat);
  const lng = Number(meta?.lng);
  modelBufferCache.set(cacheKey, {
    arrayBuffer: stored,
    resolvedUrl,
    lat: Number.isFinite(lat) ? lat : null,
    lng: Number.isFinite(lng) ? lng : null,
    parcelId: String(meta?.parcelId || '').trim().toUpperCase(),
    lastAccessAt: Date.now()
  });
  modelBufferCacheBytes += stored.byteLength;
}

export function hasCachedCustomModelBuffer(sculpture, resolveUrlFn = (u) => u) {
  const { key } = buildModelCacheKey(sculpture, resolveUrlFn);
  return Boolean(key && modelBufferCache.has(key));
}

export function getCustomModelBufferCacheStats() {
  return {
    entries: modelBufferCache.size,
    bytes: modelBufferCacheBytes,
    inFlight: modelBufferInFlight.size,
    maxEntries: MODEL_BUFFER_CACHE_MAX_ENTRIES,
    maxBytes: MODEL_BUFFER_CACHE_MAX_BYTES
  };
}

/**
 * Releases cached GLB/3D ArrayBuffers belonging to lands far away from the active viewer
 * so long browsing sessions across multiple cities stay lean on browser memory.
 */
export function evictFarCustomModelBuffers({
  centerLat,
  centerLng,
  maxDistanceMeters = 1800,
  keepParcelIds = null
} = {}) {
  const cLat = Number(centerLat);
  const cLng = Number(centerLng);
  const maxDist = Number(maxDistanceMeters);
  if (!Number.isFinite(cLat) || !Number.isFinite(cLng) || !Number.isFinite(maxDist) || maxDist <= 0) {
    return {
      evictedCount: 0,
      evictedBytes: 0,
      remainingEntries: modelBufferCache.size,
      remainingBytes: modelBufferCacheBytes
    };
  }
  const keepSet =
    keepParcelIds instanceof Set
      ? keepParcelIds
      : Array.isArray(keepParcelIds)
        ? new Set(keepParcelIds.map((id) => String(id || '').trim().toUpperCase()).filter(Boolean))
        : null;

  let evictedCount = 0;
  let evictedBytes = 0;
  for (const [key, entry] of Array.from(modelBufferCache.entries())) {
    if (!entry) continue;
    if (keepSet && entry.parcelId && keepSet.has(entry.parcelId)) continue;
    if (!Number.isFinite(entry.lat) || !Number.isFinite(entry.lng)) continue;
    const dist = haversineMeters(cLat, cLng, entry.lat, entry.lng);
    if (dist > maxDist) {
      const sz = entry.arrayBuffer?.byteLength || 0;
      modelBufferCache.delete(key);
      modelBufferCacheBytes = Math.max(0, modelBufferCacheBytes - sz);
      evictedCount += 1;
      evictedBytes += sz;
    }
  }
  if (evictedCount > 0) {
    evictIdleSharedModelAssets();
  }
  return {
    evictedCount,
    evictedBytes,
    remainingEntries: modelBufferCache.size,
    remainingBytes: modelBufferCacheBytes
  };
}

export function clearCustomModelBufferCache() {
  for (const inflight of modelBufferInFlight.values()) {
    try {
      inflight?.controller?.abort();
    } catch {
      // ignore abort failure
    }
  }
  modelBufferCache.clear();
  modelBufferInFlight.clear();
  modelBufferCacheBytes = 0;
}

function awaitWithRefCountedAbort(entry, signal) {
  if (signal?.aborted) {
    return Promise.reject(createAbortError());
  }
  entry.activeWaiters += 1;
  let released = false;
  const release = (wasAborted) => {
    if (released) return;
    released = true;
    entry.activeWaiters = Math.max(0, entry.activeWaiters - 1);
    if (wasAborted && entry.activeWaiters === 0) {
      try {
        entry.controller.abort();
      } catch {
        // ignore abort error
      }
    }
  };

  return new Promise((resolve, reject) => {
    const onAbort = () => {
      release(true);
      reject(createAbortError());
    };
    if (signal) {
      signal.addEventListener('abort', onAbort, { once: true });
    }
    entry.promise.then(
      (resolved) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (released) return;
        release(false);
        resolve({
          arrayBuffer: resolved.arrayBuffer.slice(0),
          resolvedUrl: resolved.resolvedUrl
        });
      },
      (err) => {
        if (signal) signal.removeEventListener('abort', onAbort);
        if (released) return;
        release(false);
        reject(err);
      }
    );
  });
}

async function fetchModelArrayBufferWithFallback(
  sculpture,
  resolveUrlFn,
  { signal = null, timeoutMs = MODEL_FETCH_TIMEOUT_MS } = {}
) {
  if (signal?.aborted) {
    throw createAbortError();
  }
  const cm = sculpture?.customModel || {};

  // Fast path for inline pending preview models (modelBase64 / modelData) — zero network latency
  if (cm.inlineBase64) {
    const buf = decodeBase64ToArrayBuffer(cm.inlineBase64);
    if (buf && buf.byteLength > 0) {
      return { arrayBuffer: buf, resolvedUrl: '' };
    }
  }
  if (cm.inlineText && String(cm.inlineText).trim()) {
    const encoded = new TextEncoder().encode(String(cm.inlineText));
    if (encoded.byteLength > 0) {
      return { arrayBuffer: encoded.buffer, resolvedUrl: '' };
    }
  }

  const { key: cacheKey, primaryUrl, proxyUrl, cid } = buildModelCacheKey(sculpture, resolveUrlFn);
  const spatialMeta = {
    lat: Number(sculpture?.lat),
    lng: Number(sculpture?.lng),
    parcelId: String(sculpture?.parcelId || '').trim().toUpperCase()
  };

  const candidates = [];
  const seenCandidateUrls = new Set();
  const pushCandidate = (url, auth = false) => {
    const s = String(url || '').trim();
    if (!s || seenCandidateUrls.has(s)) return;
    seenCandidateUrls.add(s);
    candidates.push({ url: s, auth });
  };
  if (primaryUrl) {
    for (const expanded of expandCatalogAssetFetchUrls(primaryUrl)) {
      pushCandidate(expanded, false);
    }
  }
  if (proxyUrl) pushCandidate(proxyUrl, true);
  if (cid && /^[a-zA-Z0-9_-]{16,128}$/.test(cid)) {
    pushCandidate(`https://gateway.pinata.cloud/ipfs/${cid}`, false);
    pushCandidate(`https://ipfs.filebase.io/ipfs/${cid}`, false);
    pushCandidate(`https://dweb.link/ipfs/${cid}`, false);
  }

  if (cacheKey) {
    const cached = readCachedModelBuffer(cacheKey, spatialMeta);
    if (cached) return cached;
    const pending = modelBufferInFlight.get(cacheKey);
    if (pending && !pending.controller.signal.aborted) {
      return awaitWithRefCountedAbort(pending, signal);
    }
  }

  const controller = new AbortController();
  const effectiveTimeoutMs =
    Number.isFinite(Number(timeoutMs)) && Number(timeoutMs) > 0
      ? Number(timeoutMs)
      : MODEL_FETCH_TIMEOUT_MS;
  const runFetch = (async () => {
    let lastErr = null;
    for (const candidate of candidates) {
      if (controller.signal.aborted) {
        throw createAbortError();
      }
      const attemptController = new AbortController();
      let timedOut = false;
      const forwardAbort = () => attemptController.abort();
      controller.signal.addEventListener('abort', forwardAbort, { once: true });
      const timeoutId = setTimeout(() => {
        timedOut = true;
        attemptController.abort();
      }, effectiveTimeoutMs);
      try {
        const headers = {};
        if (candidate.auth) {
          let token = '';
          try {
            token = getStoredToken();
          } catch {
            token = '';
          }
          if (token) headers.Authorization = `Bearer ${token}`;
        }
        const res = await fetch(candidate.url, {
          mode: 'cors',
          signal: attemptController.signal,
          ...(Object.keys(headers).length > 0 ? { headers } : {})
        });
        if (!res.ok) {
          lastErr = new Error(`Model fetch failed (${res.status}) for ${candidate.url}`);
          continue;
        }
        const buf = await res.arrayBuffer();
        if (controller.signal.aborted) {
          throw createAbortError();
        }
        if (!buf || buf.byteLength === 0) {
          lastErr = new Error(`Empty model response from ${candidate.url}`);
          continue;
        }
        if (cacheKey) {
          writeCachedModelBuffer(cacheKey, buf, candidate.url, spatialMeta);
        }
        return { arrayBuffer: buf, resolvedUrl: candidate.url };
      } catch (err) {
        if (controller.signal.aborted) {
          throw createAbortError();
        }
        if (timedOut) {
          lastErr = new Error(`Model fetch timed out (${effectiveTimeoutMs}ms) for ${candidate.url}`);
          continue;
        }
        if (isModelAbortError(err)) {
          throw createAbortError();
        }
        lastErr = err;
      } finally {
        clearTimeout(timeoutId);
        controller.signal.removeEventListener('abort', forwardAbort);
      }
    }

    throw lastErr || new Error('Could not download 3D model asset.');
  })();

  const entry = { promise: runFetch, controller, activeWaiters: 0 };
  if (cacheKey) {
    modelBufferInFlight.set(cacheKey, entry);
  }
  // Prevent unhandled rejection if all waiters abort before the fetch settles
  runFetch.catch(() => {});
  try {
    return await awaitWithRefCountedAbort(entry, signal);
  } finally {
    if (cacheKey && modelBufferInFlight.get(cacheKey) === entry && entry.activeWaiters === 0) {
      modelBufferInFlight.delete(cacheKey);
    }
  }
}

/**
 * Low-cost raw byte prefetch into the bounded ArrayBuffer cache (zero Three.js parsing or
 * GPU texture upload) so panning into an adjacent land mounts its 3D models immediately.
 */
export async function prefetchCustomModelBuffer(
  sculpture,
  resolveUrlFn = (u) => u,
  { signal = null, timeoutMs = MODEL_FETCH_TIMEOUT_MS } = {}
) {
  const cm = sculpture?.customModel;
  if (!cm?.format || cm.inlineBase64 || cm.inlineText) return false;
  if (signal?.aborted) return false;
  const effectiveResolveUrl = typeof resolveUrlFn === 'function' ? resolveUrlFn : (u) => u;
  if (hasCachedCustomModelBuffer(sculpture, effectiveResolveUrl)) return true;
  try {
    await fetchModelArrayBufferWithFallback(sculpture, effectiveResolveUrl, { signal, timeoutMs });
    return true;
  } catch {
    return false;
  }
}

export async function loadCustomModelObject(
  sculpture,
  resolveUrlFn = (u) => u,
  options = {}
) {
  const cm = sculpture?.customModel;
  if (!cm?.format) return null;

  const effectiveResolveUrl =
    typeof resolveUrlFn === 'function' ? resolveUrlFn : (u) => u;
  const effectiveOptions =
    resolveUrlFn && typeof resolveUrlFn === 'object' ? resolveUrlFn : options || {};
  const {
    maxAnisotropy = 8,
    applyCustomScale = true,
    meshStats = undefined,
    signal = null,
    timeoutMs = MODEL_FETCH_TIMEOUT_MS
  } = effectiveOptions;

  if (signal?.aborted) {
    throw createAbortError();
  }

  const format = String(cm.format || '').toLowerCase();
  const { arrayBuffer, resolvedUrl } = await fetchModelArrayBufferWithFallback(
    sculpture,
    effectiveResolveUrl,
    { signal, timeoutMs }
  );
  if (signal?.aborted) {
    throw createAbortError();
  }
  const basePath = resolvedUrl.includes('/')
    ? resolvedUrl.slice(0, resolvedUrl.lastIndexOf('/') + 1)
    : '';

  const effectiveScale = extractSculptureScale(sculpture);
  const effectiveCustomModel = {
    ...cm,
    scale: effectiveScale
  };
  const normalized = await parseCustomModelBytes(arrayBuffer, format, effectiveCustomModel, {
    maxAnisotropy,
    applyCustomScale,
    basePath,
    meshStats: meshStats !== undefined ? meshStats : sculpture?.meshStats || null
  });
  if (signal?.aborted) {
    if (normalized?.object3d) disposeObject3D(normalized.object3d);
    throw createAbortError();
  }

  normalized.object3d.traverse((obj) => {
    if (obj.isMesh || obj.isPoints || obj.isLine) {
      obj.userData.sculpture = sculpture;
    }
  });
  return normalized;
}
