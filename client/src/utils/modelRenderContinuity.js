import * as THREE from 'three';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';

/**
 * Canonical cross-device 3D rendering continuity preset shared across:
 * - Desktop 3D Map (MapView3D / map3dSculptureLayer)
 * - Desktop Land & Sculpture Previews (landPreviewRenderer / sculptureThumbnailRenderer)
 * - Full Sculpture & Approval Viewer (SculptureViewer3D)
 * - Inline Notification 3D Preview (NotificationModelPreview3D)
 * - Mobile AR Viewport (ARViewportCanvas)
 *
 * Ensures consistent color space, ACES Filmic tone mapping, balanced neutral studio
 * lighting + PMREM environment reflections (preventing dark/black metallic GLBs on
 * mobile GPUs), deterministic grounding, and full-model camera framing across all devices.
 */
export const MODEL_RENDER_CONTINUITY = Object.freeze({
  colorSpace: THREE.SRGBColorSpace,
  toneMapping: THREE.ACESFilmicToneMapping,
  toneMappingExposure: 1.06,
  maxDprDesktop: 2,
  maxDprMobile: 2,
  hemiSkyColor: 0xe6f3ff,
  hemiGroundColor: 0x263147,
  hemiIntensity: 0.92,
  keyColor: 0xffffff,
  keyIntensity: 1.38,
  keyPosition: Object.freeze([6.5, 11.5, 7.5]),
  fillColor: 0xd8ecff,
  fillIntensity: 0.52,
  fillPosition: Object.freeze([-7.0, 5.5, 5.5]),
  rimColor: 0x6ef7e4,
  rimIntensity: 0.42,
  rimPosition: Object.freeze([-6.0, 6.5, -7.5]),
  defaultEnvMapIntensity: 1.0,
  defaultFramingPadding: 1.24,
  defaultPreviewYawRad: Math.PI * 0.22,
  defaultPreviewPitchRad: 0.34
});

export function applyUnifiedRendererSettings(renderer, { isMobile = false, maxDpr = null } = {}) {
  if (!renderer) return renderer;
  try {
    renderer.outputColorSpace = MODEL_RENDER_CONTINUITY.colorSpace;
  } catch {
    // ignore on mock renderers
  }
  try {
    renderer.toneMapping = MODEL_RENDER_CONTINUITY.toneMapping;
    renderer.toneMappingExposure = MODEL_RENDER_CONTINUITY.toneMappingExposure;
  } catch {
    // ignore
  }
  if (typeof renderer.setPixelRatio === 'function') {
    const rawDpr =
      typeof window !== 'undefined' && Number.isFinite(Number(window.devicePixelRatio))
        ? Number(window.devicePixelRatio)
        : 1;
    const cap = Number.isFinite(Number(maxDpr))
      ? Number(maxDpr)
      : isMobile
      ? MODEL_RENDER_CONTINUITY.maxDprMobile
      : MODEL_RENDER_CONTINUITY.maxDprDesktop;
    renderer.setPixelRatio(Math.max(1, Math.min(cap, rawDpr)));
  }
  return renderer;
}

/**
 * Attaches the unified 3-point studio lighting rig + optional PMREM RoomEnvironment so
 * PBR/metallic GLB models and voxel sculptures match across desktop, iOS, and Android.
 */
export function attachUnifiedStudioLighting(
  scene,
  renderer = null,
  {
    includeEnvironment = true,
    enableShadows = false,
    shadowMapSize = 1024,
    lightScale = 1
  } = {}
) {
  if (!scene) return { lights: [], envRT: null, dispose: () => {} };
  const scale = Number.isFinite(Number(lightScale)) && Number(lightScale) > 0 ? Number(lightScale) : 1;

  const hemi = new THREE.HemisphereLight(
    MODEL_RENDER_CONTINUITY.hemiSkyColor,
    MODEL_RENDER_CONTINUITY.hemiGroundColor,
    MODEL_RENDER_CONTINUITY.hemiIntensity * scale
  );
  scene.add(hemi);

  const keyLight = new THREE.DirectionalLight(
    MODEL_RENDER_CONTINUITY.keyColor,
    MODEL_RENDER_CONTINUITY.keyIntensity * scale
  );
  keyLight.position.set(...MODEL_RENDER_CONTINUITY.keyPosition);
  if (enableShadows) {
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(shadowMapSize, shadowMapSize);
  }
  scene.add(keyLight);

  const fillLight = new THREE.DirectionalLight(
    MODEL_RENDER_CONTINUITY.fillColor,
    MODEL_RENDER_CONTINUITY.fillIntensity * scale
  );
  fillLight.position.set(...MODEL_RENDER_CONTINUITY.fillPosition);
  scene.add(fillLight);

  const rimLight = new THREE.DirectionalLight(
    MODEL_RENDER_CONTINUITY.rimColor,
    MODEL_RENDER_CONTINUITY.rimIntensity * scale
  );
  rimLight.position.set(...MODEL_RENDER_CONTINUITY.rimPosition);
  scene.add(rimLight);

  let envRT = null;
  if (includeEnvironment && renderer && typeof THREE.PMREMGenerator === 'function') {
    try {
      const pmrem = new THREE.PMREMGenerator(renderer);
      const roomEnv = new RoomEnvironment();
      envRT = pmrem.fromScene(roomEnv, 0.04);
      scene.environment = envRT.texture;
      roomEnv.dispose?.();
      pmrem.dispose();
    } catch {
      envRT = null;
    }
  }

  return {
    lights: [hemi, keyLight, fillLight, rimLight],
    hemi,
    keyLight,
    fillLight,
    rimLight,
    envRT,
    dispose: () => {
      try {
        if (envRT) {
          if (scene.environment === envRT.texture) scene.environment = null;
          envRT.dispose();
        }
      } catch {
        // ignore
      }
    }
  };
}

/**
 * Normalizes materials across desktop/iOS/Android GPUs so PBR models never render
 * pitch-black or color-shifted due to missing sRGB flags, extreme roughness, or zero env intensity.
 */
export function normalizeMaterialContinuity(root, { maxAnisotropy = 8 } = {}) {
  if (!root || typeof root.traverse !== 'function') return root;
  const aniso = Math.max(1, Math.min(16, Number(maxAnisotropy) || 8));

  root.traverse((obj) => {
    if (!obj?.isMesh && !obj?.isPoints && !obj?.isLine) return;
    if (
      obj.isMesh &&
      obj.geometry &&
      !obj.geometry.attributes?.normal &&
      typeof obj.geometry.computeVertexNormals === 'function'
    ) {
      obj.geometry.computeVertexNormals();
    }
    const mats = Array.isArray(obj.material) ? obj.material : obj.material ? [obj.material] : [];
    for (const mat of mats) {
      if (!mat) continue;
      if (mat.map && mat.map.colorSpace !== THREE.SRGBColorSpace) {
        mat.map.colorSpace = THREE.SRGBColorSpace;
        mat.map.needsUpdate = true;
      }
      if (mat.emissiveMap && mat.emissiveMap.colorSpace !== THREE.SRGBColorSpace) {
        mat.emissiveMap.colorSpace = THREE.SRGBColorSpace;
        mat.emissiveMap.needsUpdate = true;
      }
      if (Number.isFinite(mat.metalness) && mat.metalness > 0.85 && Number.isFinite(mat.roughness) && mat.roughness < 0.12) {
        // Prevent mirror-black artifacts on low-precision mobile WebGL shaders
        mat.roughness = 0.14;
      }
      if ('envMapIntensity' in mat && (!Number.isFinite(mat.envMapIntensity) || mat.envMapIntensity === 0)) {
        mat.envMapIntensity = MODEL_RENDER_CONTINUITY.defaultEnvMapIntensity;
      }
      for (const slot of [
        'map',
        'normalMap',
        'roughnessMap',
        'metalnessMap',
        'emissiveMap',
        'aoMap',
        'bumpMap',
        'specularMap',
        'alphaMap'
      ]) {
        const tex = mat[slot];
        if (!tex) continue;
        tex.magFilter = THREE.LinearFilter;
        tex.minFilter =
          tex.generateMipmaps === false ? THREE.LinearFilter : THREE.LinearMipmapLinearFilter;
        tex.anisotropy = Math.max(tex.anisotropy || 1, aniso);
        tex.needsUpdate = true;
      }
      mat.needsUpdate = true;
    }
  });
  return root;
}

/**
 * Centers an Object3D horizontally on (0, *, 0) and anchors its bottom cleanly at y = 0,
 * returning its bounding sphere radius and center for deterministic full-model framing.
 */
export function groundAndCenterObject3D(object3d) {
  if (!object3d) {
    return {
      center: new THREE.Vector3(0, 0.5, 0),
      size: new THREE.Vector3(1, 1, 1),
      radius: 0.9
    };
  }
  object3d.updateMatrixWorld?.(true);
  const box = new THREE.Box3().setFromObject(object3d);
  if (box.isEmpty()) {
    return {
      center: new THREE.Vector3(0, 0.5, 0),
      size: new THREE.Vector3(1, 1, 1),
      radius: 0.9
    };
  }
  const center = new THREE.Vector3();
  const size = new THREE.Vector3();
  box.getCenter(center);
  box.getSize(size);

  object3d.position.x -= center.x;
  object3d.position.y -= box.min.y;
  object3d.position.z -= center.z;
  object3d.updateMatrixWorld?.(true);

  const groundedBox = new THREE.Box3().setFromObject(object3d);
  const groundedCenter = new THREE.Vector3();
  const sphere = new THREE.Sphere();
  groundedBox.getCenter(groundedCenter);
  groundedBox.getBoundingSphere(sphere);

  return {
    center: groundedCenter,
    size,
    radius: Math.max(0.25, sphere.radius || size.length() * 0.5)
  };
}

/**
 * Computes exact camera distance so the ENTIRE 3D model fits cleanly inside any viewport
 * aspect ratio (portrait mobile card, wide notification card, or desktop modal) with zero clipping.
 */
export function computeFullModelCameraDistance({
  radius = 1,
  fovDeg = 38,
  aspect = 1.5,
  padding = MODEL_RENDER_CONTINUITY.defaultFramingPadding
} = {}) {
  const safeRadius = Math.max(0.15, Number(radius) || 1);
  const safeAspect = Math.max(0.4, Math.min(4, Number(aspect) || 1.5));
  const vFovRad = THREE.MathUtils.degToRad(Math.max(20, Math.min(75, Number(fovDeg) || 38)));
  const hFovRad = 2 * Math.atan(Math.tan(vFovRad / 2) * safeAspect);
  const limitingHalfFov = Math.max(0.18, Math.min(vFovRad / 2, hFovRad / 2));
  const dist = (safeRadius / Math.sin(limitingHalfFov)) * Math.max(1.05, Number(padding) || 1.24);
  return Math.max(0.9, dist);
}
