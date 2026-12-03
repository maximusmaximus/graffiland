import * as THREE from 'three';
import { GRAFFITI_PALETTE, VOXEL_STEP } from '../../../shared/constants.mjs';

export { GRAFFITI_PALETTE, VOXEL_STEP };

export function snapCoord(val, step = VOXEL_STEP) {
  return Math.round(Math.round(val / step) * step * 1000) / 1000;
}

export function voxelKey(x, y, z) {
  return `${Math.round(x * 1000)}:${Math.round(y * 1000)}:${Math.round(z * 1000)}`;
}

/**
 * Converts Web DeviceOrientation Euler angles (degrees) to a Three.js camera Quaternion.
 */
export function deviceOrientationToQuaternion(alphaDeg, betaDeg, gammaDeg, screenOrientDeg = 0) {
  const alpha = THREE.MathUtils.degToRad(alphaDeg || 0);
  const beta = THREE.MathUtils.degToRad(betaDeg || 0);
  const gamma = THREE.MathUtils.degToRad(gammaDeg || 0);
  const orient = THREE.MathUtils.degToRad(screenOrientDeg || 0);

  const zee = new THREE.Vector3(0, 0, 1);
  const euler = new THREE.Euler(beta, alpha, -gamma, 'YXZ');
  const q = new THREE.Quaternion().setFromEuler(euler);
  const q1 = new THREE.Quaternion(-Math.sqrt(0.5), 0, 0, Math.sqrt(0.5)); // -PI/2 around X
  const q0 = new THREE.Quaternion().setFromAxisAngle(zee, -orient);

  q.multiply(q1);
  q.multiply(q0);
  return q;
}

export function latLngOffsetMeters(originLat, originLng, targetLat, targetLng) {
  const latRad = (originLat * Math.PI) / 180;
  const north = (targetLat - originLat) * 111320;
  const east = (targetLng - originLng) * 111320 * Math.cos(latRad);
  return { east, north };
}

/**
 * Computes directional light vector in local East (+X), Up (+Y), South (+Z) meters
 * matching the physical solar azimuth & elevation at (lat, lng).
 */
export function computeSolarLightVector(lat, lng, date = new Date()) {
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) {
    return { x: 4, y: 8, z: 3, isDaylight: true, solarAltitudeDeg: 55, solarAzimuthDeg: 145 };
  }
  const start = new Date(Date.UTC(date.getUTCFullYear(), 0, 0));
  const dayOfYear = Math.floor((date - start) / 86400000);
  const utcHours =
    date.getUTCHours() + date.getUTCMinutes() / 60 + date.getUTCSeconds() / 3600;
  const gamma = ((2 * Math.PI) / 365) * (dayOfYear - 1 + (utcHours - 12) / 24);
  const decl =
    0.006918 -
    0.399912 * Math.cos(gamma) +
    0.070257 * Math.sin(gamma) -
    0.006758 * Math.cos(2 * gamma) +
    0.000907 * Math.sin(2 * gamma);

  const solarTimeHours = (((utcHours + lng / 15) % 24) + 24) % 24;
  const hourAngle = ((solarTimeHours - 12) * 15 * Math.PI) / 180;
  const latRad = (lat * Math.PI) / 180;
  const sinAlt =
    Math.sin(latRad) * Math.sin(decl) +
    Math.cos(latRad) * Math.cos(decl) * Math.cos(hourAngle);
  const altRad = Math.asin(Math.max(-1, Math.min(1, sinAlt)));
  const altDeg = (altRad * 180) / Math.PI;

  const cosAltLat = Math.cos(latRad) * Math.cos(altRad);
  let azDeg = 180;
  if (Math.abs(cosAltLat) > 1e-5) {
    const cosAz = (Math.sin(decl) - Math.sin(latRad) * Math.sin(altRad)) / cosAltLat;
    let az = (Math.acos(Math.max(-1, Math.min(1, cosAz))) * 180) / Math.PI;
    if (Math.sin(hourAngle) > 0) az = 360 - az;
    azDeg = az;
  }

  // If nighttime/deep twilight, use an elevated moonlight/streetlight shadow angle
  const clampedAltRad = THREE.MathUtils.degToRad(Math.max(24, altDeg));
  const azRad = THREE.MathUtils.degToRad(azDeg);
  const dist = 12;
  const horiz = Math.cos(clampedAltRad) * dist;
  return {
    x: Math.sin(azRad) * horiz,
    y: Math.sin(clampedAltRad) * dist,
    z: -Math.cos(azRad) * horiz,
    isDaylight: altDeg > 2,
    solarAltitudeDeg: Math.round(altDeg * 10) / 10,
    solarAzimuthDeg: Math.round(azDeg * 10) / 10
  };
}

/**
 * Generates live camera equirectangular reflections (PMREM) + matching sky/ground ambient colors.
 * Supports upgrading capture resolution from `standard` (256x128) to `ultra` (512x256) when a
 * land is framed in Preview HQ mode, plus a crisp procedural studio-sky fallback for WebXR.
 */
export function createLiveEnvUpdater(renderer) {
  const pmrem = new THREE.PMREMGenerator(renderer);
  pmrem.compileEquirectangularShader();

  let envW = 256;
  let envH = 128;
  const canvas = document.createElement('canvas');
  canvas.width = envW;
  canvas.height = envH;
  const ctx = canvas.getContext('2d');
  let tex = new THREE.CanvasTexture(canvas);
  tex.mapping = THREE.EquirectangularReflectionMapping;
  tex.colorSpace = THREE.SRGBColorSpace;

  const sampleCanvas = document.createElement('canvas');
  sampleCanvas.width = 8;
  sampleCanvas.height = 4;
  const sampleCtx = sampleCanvas.getContext('2d', { willReadFrequently: true });

  let currentTarget = null;
  let studioTarget = null;

  function ensureCanvasSize(resolutionTier) {
    const nextW = resolutionTier === 'ultra' ? 512 : 256;
    const nextH = resolutionTier === 'ultra' ? 256 : 128;
    if (nextW === envW && nextH === envH) return;
    envW = nextW;
    envH = nextH;
    canvas.width = envW;
    canvas.height = envH;
    tex.dispose();
    tex = new THREE.CanvasTexture(canvas);
    tex.mapping = THREE.EquirectangularReflectionMapping;
    tex.colorSpace = THREE.SRGBColorSpace;
  }

  function update(videoEl, { resolutionTier = 'standard' } = {}) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight || !ctx) {
      return null;
    }

    ensureCanvasSize(resolutionTier);
    const halfW = envW >> 1;
    const halfH = envH >> 1;

    // Upper hemisphere: live camera wrap (mirrored horizontally for 360 seamlessness, no CPU blur)
    try {
      ctx.drawImage(videoEl, 0, 0, halfW, halfH);
      ctx.save();
      ctx.translate(envW, 0);
      ctx.scale(-1, 1);
      ctx.drawImage(videoEl, 0, 0, halfW, halfH);
      ctx.restore();
    } catch {
      return null;
    }

    // Lower hemisphere: fast flipped & tinted ground bounce
    ctx.save();
    ctx.translate(0, envH);
    ctx.scale(1, -1);
    ctx.drawImage(canvas, 0, 0, envW, halfH, 0, 0, envW, halfH);
    ctx.restore();
    ctx.fillStyle = 'rgba(0, 0, 0, 0.36)';
    ctx.fillRect(0, halfH, envW, halfH);

    tex.needsUpdate = true;
    const nextTarget = pmrem.fromEquirectangular(tex);
    if (currentTarget) currentTarget.dispose();
    currentTarget = nextTarget;

    // Sample sky (top band) and ground (bottom band) average colors from tiny 8x4 buffer
    sampleCtx.drawImage(canvas, 0, 0, 8, 4);
    const px = sampleCtx.getImageData(0, 0, 8, 4).data;
    const avgBandHex = (startRow, rows) => {
      let r = 0;
      let g = 0;
      let b = 0;
      const n = rows * 8;
      for (let y = startRow; y < startRow + rows; y++) {
        for (let x = 0; x < 8; x++) {
          const i = (y * 8 + x) * 4;
          r += px[i];
          g += px[i + 1];
          b += px[i + 2];
        }
      }
      return (
        ((Math.round(r / n) & 0xff) << 16) |
        ((Math.round(g / n) & 0xff) << 8) |
        (Math.round(b / n) & 0xff)
      );
    };

    return {
      envTexture: nextTarget.texture,
      skyColor: avgBandHex(0, 1),
      groundColor: avgBandHex(3, 1),
      resolution: { width: envW, height: envH }
    };
  }

  function getStudioFallbackEnv() {
    if (studioTarget) {
      return {
        envTexture: studioTarget.texture,
        skyColor: 0xdbeafe,
        groundColor: 0x334155
      };
    }
    const sCanvas = document.createElement('canvas');
    sCanvas.width = 512;
    sCanvas.height = 256;
    const sCtx = sCanvas.getContext('2d');
    if (!sCtx) return null;

    const grad = sCtx.createLinearGradient(0, 0, 0, 256);
    grad.addColorStop(0.0, '#7db4f0');
    grad.addColorStop(0.32, '#dbeafe');
    grad.addColorStop(0.49, '#f8fafc');
    grad.addColorStop(0.52, '#5c6978');
    grad.addColorStop(1.0, '#1e293b');
    sCtx.fillStyle = grad;
    sCtx.fillRect(0, 0, 512, 256);

    // Subtle crisp key highlight + cool fill lobe so metallic/glass PBR pops in WebXR
    const sunGrad = sCtx.createRadialGradient(136, 56, 4, 136, 56, 72);
    sunGrad.addColorStop(0, 'rgba(255, 252, 240, 0.96)');
    sunGrad.addColorStop(0.4, 'rgba(255, 244, 214, 0.45)');
    sunGrad.addColorStop(1, 'rgba(255, 244, 214, 0)');
    sCtx.fillStyle = sunGrad;
    sCtx.fillRect(0, 0, 512, 160);

    const rimGrad = sCtx.createRadialGradient(388, 74, 4, 388, 74, 88);
    rimGrad.addColorStop(0, 'rgba(186, 230, 253, 0.72)');
    rimGrad.addColorStop(1, 'rgba(186, 230, 253, 0)');
    sCtx.fillStyle = rimGrad;
    sCtx.fillRect(0, 0, 512, 160);

    const sTex = new THREE.CanvasTexture(sCanvas);
    sTex.mapping = THREE.EquirectangularReflectionMapping;
    sTex.colorSpace = THREE.SRGBColorSpace;
    studioTarget = pmrem.fromEquirectangular(sTex);
    sTex.dispose();

    return {
      envTexture: studioTarget.texture,
      skyColor: 0xdbeafe,
      groundColor: 0x334155
    };
  }

  function dispose() {
    if (currentTarget) currentTarget.dispose();
    if (studioTarget) studioTarget.dispose();
    tex.dispose();
    pmrem.dispose();
  }

  return { update, getStudioFallbackEnv, dispose };
}

export function createVoxelMaterial(colorHex = '#00f5d4', material = 'matte', opacity = 1) {
  const color = new THREE.Color(colorHex || '#00f5d4');
  if (material === 'neon') {
    return new THREE.MeshStandardMaterial({
      color,
      emissive: color,
      emissiveIntensity: 0.85,
      roughness: 0.16,
      metalness: 0.35,
      envMapIntensity: 1.5,
      transparent: opacity < 1,
      opacity
    });
  }
  if (material === 'glass') {
    return new THREE.MeshPhysicalMaterial({
      color,
      roughness: 0.06,
      metalness: 0.1,
      clearcoat: 1.0,
      clearcoatRoughness: 0.05,
      reflectivity: 0.95,
      envMapIntensity: 1.9,
      transparent: true,
      opacity: Math.min(0.72, opacity)
    });
  }
  return new THREE.MeshStandardMaterial({
    color,
    roughness: 0.35,
    metalness: 0.24,
    envMapIntensity: 1.3,
    transparent: opacity < 1,
    opacity
  });
}

let sharedUnitBoxGeo = null;
function getSharedUnitBoxGeo() {
  if (!sharedUnitBoxGeo) {
    sharedUnitBoxGeo = new THREE.BoxGeometry(VOXEL_STEP * 0.96, VOXEL_STEP * 0.96, VOXEL_STEP * 0.96);
  }
  return sharedUnitBoxGeo;
}

export function disposeObject3D(root) {
  if (!root) return;
  root.traverse((obj) => {
    if (obj.geometry && obj.geometry !== sharedUnitBoxGeo && typeof obj.geometry.dispose === 'function') {
      obj.geometry.dispose();
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const m of mats) {
      if (m && typeof m.dispose === 'function') {
        m.dispose();
      }
    }
  });
}

/**
 * Builds an instanced Three.js group from voxel data (one InstancedMesh per color/material bucket).
 * Supports distance LOD simplification (`simplifyLod`) to sustain mobile frame rates.
 */
export function buildVoxelGroup(
  voxels = [],
  { scale = 1, opacity = 1, simplifyLod = false } = {}
) {
  const group = new THREE.Group();
  if (!Array.isArray(voxels) || voxels.length === 0) return group;

  const stride = simplifyLod && voxels.length > 160 ? Math.max(2, Math.ceil(voxels.length / 140)) : 1;
  const sourceVoxels =
    stride > 1 ? voxels.filter((_, idx) => idx % stride === 0) : voxels;

  const unitGeo = getSharedUnitBoxGeo();
  const buckets = new Map();
  const matCache = new Map();

  for (const v of sourceVoxels) {
    const key = `${v.color}|${v.material || 'matte'}|${opacity}`;
    if (!buckets.has(key)) {
      buckets.set(key, []);
      matCache.set(key, createVoxelMaterial(v.color, v.material || 'matte', opacity));
    }
    buckets.get(key).push(v);
  }

  const dummy = new THREE.Object3D();
  for (const [key, list] of buckets.entries()) {
    const mat = matCache.get(key);
    const inst = new THREE.InstancedMesh(unitGeo, mat, list.length);
    for (let i = 0; i < list.length; i += 1) {
      const v = list[i];
      dummy.position.set((v.x || 0) * scale, (v.y || 0) * scale, (v.z || 0) * scale);
      const vScale = (v.scale ?? 1) * scale * (simplifyLod && stride > 1 ? 1.2 : 1);
      dummy.scale.setScalar(vScale);
      dummy.updateMatrix();
      inst.setMatrixAt(i, dummy.matrix);
    }
    inst.instanceMatrix.needsUpdate = true;
    inst.computeBoundingSphere();
    inst.castShadow = !simplifyLod;
    inst.receiveShadow = !simplifyLod;
    inst.userData.voxel = list[0];
    inst.userData.voxels = list;
    group.add(inst);
  }
  return group;
}

export function computeCenteredBounds(voxels = []) {
  if (!voxels.length) {
    return { center: new THREE.Vector3(0, 0, 0), radius: 1 };
  }
  const box = new THREE.Box3();
  for (const v of voxels) {
    box.expandByPoint(new THREE.Vector3(v.x, v.y, v.z));
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);
  const radius = Math.max(0.8, size.length() * 0.65);
  return { center, radius };
}
