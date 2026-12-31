import React, { useEffect, useRef, useState } from 'react';
import * as THREE from 'three';
import { OrbitControls } from 'three/examples/jsm/controls/OrbitControls.js';
import { RoomEnvironment } from 'three/examples/jsm/environments/RoomEnvironment.js';
import {
  computeRotatedBoxDimensions,
  extractSculptureBaseDimensions,
  extractSculptureRotation,
  extractSculptureScale,
  tiltToRadians,
  yawToRadians
} from '../../../shared/sculpturePlacement.mjs';
import { formatShortLength } from '../utils/measurementUnits.js';
import { api, resolveApiUrl } from '../utils/api.js';
import { MODEL_RENDER_CONTINUITY } from '../utils/modelRenderContinuity.js';
import { flushTelemetry, trackTelemetryEvent } from '../utils/clientTelemetry.js';
import { resolveWebGlRendererBudget } from '../utils/mobileGpuBudget.js';
import {
  enforceCrispTexturesAndShading,
  loadCustomModelObject
} from '../utils/customModelLoader.js';
import {
  computeInsideLandModelFraming,
  computeIsometricLandFraming,
  computeIsometricModelFraming,
  ISOMETRIC_PREVIEW_FOV_DEG
} from '../utils/isometricCameraFraming.js';
import {
  GIZMO_BOX_FACES,
  GIZMO_FACE_BALL_FACES,
  computeFaceAxisDragSpec,
  computeFaceAxisDragTransform,
  computeFaceAxisGuideSpan,
  computeFaceDragPlaneSpec,
  computeFaceDragTransform,
  computeFaceWorldNormal,
  computeTiltRotationFromDrag,
  isFaceFacingCamera,
  selectPerpendicularTiltBars
} from '../utils/gizmoFaceDrag.js';
import { computeBoxGizmoSizing } from '../utils/gizmoHandleSizing.js';
import {
  createDepthFadedThreeBoxWireframe,
  updateThreeWireframeDepthFade
} from '../utils/prismDepthFade.js';
import {
  buildViewerHudReservedRects,
  computeViewerArtworkCallouts
} from '../utils/viewerArtworkCallouts.js';
import {
  buildVoxelGroup,
  disposeObject3D,
  VOXEL_STEP
} from './VoxelEngine3D.js';
import ShareIcon from './ShareIcon.jsx';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import ScrollingCalloutTitle from './ScrollingCalloutTitle.jsx';
import InfoTip from './InfoTip.jsx';
import WebglPausedInlineNotice from './WebglPausedInlineNotice.jsx';
import XeroIcon from './XeroIcon.jsx';

function clearGroup(group) {
  if (!group) return;
  while (group.children.length > 0) {
    const child = group.children[0];
    group.remove(child);
    disposeObject3D(child);
  }
}

function normalizeYawDeg(deg) {
  let d = Number(deg || 0);
  while (d > 180) d -= 360;
  while (d < -180) d += 360;
  return Math.round(d);
}

function applyGhostMaterialToObject3D(
  rootObj,
  { tintHex = 0x60a5fa, opacity = 0.36, emissiveIntensity = 0.32 } = {}
) {
  const ghostMaterials = [];
  if (!rootObj) return ghostMaterials;
  const tintColor = new THREE.Color(tintHex);

  const convertMat = (orig) => {
    const baseColor = orig?.color?.clone ? orig.color.clone() : new THREE.Color(0xcbd5e1);
    baseColor.lerp(tintColor, 0.38);
    const ghostMat = new THREE.MeshStandardMaterial({
      color: baseColor,
      map: orig?.map || null,
      alphaMap: orig?.alphaMap || null,
      vertexColors: Boolean(orig?.vertexColors),
      transparent: true,
      opacity,
      depthWrite: false,
      emissive: tintColor.clone(),
      emissiveIntensity,
      roughness: 0.45,
      metalness: 0.08,
      side: THREE.DoubleSide
    });
    ghostMaterials.push(ghostMat);
    return ghostMat;
  };

  rootObj.traverse((node) => {
    if (!node?.isMesh) return;
    node.castShadow = false;
    node.receiveShadow = false;
    node.renderOrder = 2;
    const prevMat = node.material;
    if (Array.isArray(prevMat)) {
      node.material = prevMat.map((m) => {
        const next = convertMat(m);
        if (m && typeof m.dispose === 'function') m.dispose();
        return next;
      });
    } else if (prevMat) {
      node.material = convertMat(prevMat);
      if (typeof prevMat.dispose === 'function') prevMat.dispose();
    } else {
      node.material = convertMat(null);
    }
  });
  return ghostMaterials;
}

function updateGhostMaterialsStyle(materials, { tintHex, opacity, emissiveIntensity }) {
  if (!Array.isArray(materials) || materials.length === 0) return;
  for (const mat of materials) {
    if (!mat) continue;
    if (mat.emissive && tintHex !== undefined) {
      mat.emissive.setHex(tintHex);
    }
    if (opacity !== undefined) {
      mat.opacity = opacity;
    }
    if (emissiveIntensity !== undefined) {
      mat.emissiveIntensity = emissiveIntensity;
    }
  }
}

function buildSiblingGeometrySignature(sib) {
  const sc = sib?.sculpture || null;
  if (!sc) return `${sib?.id || ''}|box`;
  const fmt = sc.customModel?.format || '';
  const cid = sc.customModel?.ipfsCid || '';
  const dl = sc.customModel?.downloadUrl || sc.modelGlbUrl || '';
  const rotY = Number(sc.customModel?.rotationY || 0);
  const voxLen = Array.isArray(sc.voxels) ? sc.voxels.length : 0;
  const voxCnt = Number(sc.voxelCount || 0);
  return `${sc.id || sib.id}|${fmt}|${cid}|${dl}|${rotY}|${voxLen}|${voxCnt}`;
}

export default function SculptureViewer3D({
  sculpture = null,
  voxels = [],
  height = 300,
  fillHeight = false,
  autoRotate = true,
  autoRotateSpeed = 1.4,
  autoRotateResumeDelayMs = 2000,
  fitMarginFraction = 0,
  cleanShowcase = false,
  isometricFocus = false,
  cameraFocus = 'model', // 'model' | 'land'
  targetViewportAreaFraction = null,
  resetViewTick = 0,
  liveCursor = null,
  liveQuaternion = null,
  liveTransform = null,
  parcelVolume = null,
  siblingBoxes = [],
  showLandBounds = false,
  showEditGizmo = false,
  showVerticalHeightBadge = true,
  maxSafeScale = 60,
  moveRanges = null,
  placementBlocked = false,
  unitSystem = 'imperial',
  minimalMobileHud = false,
  seamlessBottom = false,
  viewLabel = '',
  onMobileResetOrigin = null,
  showArtworkCallouts = true,
  cornerTopLeftExtra = null,
  cornerTopRight = null,
  cornerBottomLeft = null,
  onModelBoundsMeasured = null,
  onModelClick = null,
  onTransformStart = null,
  onTransformChange = null,
  onSelectSibling = null,
  switchingSiblingId = '',
  isOwner = false,
  onEditArtwork = null,
  onRequestDeleteArtwork = null,
  onCopyArtworkLink = null,
  linkCopied = false,
  canUndoEdit = false,
  canRedoEdit = false,
  canSaveArtwork = false,
  savingArtwork = false,
  hasUnsavedChanges = false,
  onUndoEdit = null,
  onRedoEdit = null,
  onSaveArtwork = null,
  captureSnapshotRef = null
}) {
  const hostRef = useRef(null);
  const groupRef = useRef(null);
  const modelRotatorRef = useRef(null);
  const modelContentRef = useRef(null);
  const landOverlayRef = useRef(null);
  const siblingOverlayRef = useRef(null);
  const siblingGhostGroupRef = useRef(null);
  const siblingGhostEntriesRef = useRef(new Map());
  const siblingHitMeshesRef = useRef([]);
  const gizmoOverlayRef = useRef(null);
  const axisGuideOverlayRef = useRef(null);
  const axisGuideSigRef = useRef('');
  const gizmoHitMeshesRef = useRef([]);
  const gizmoFaceMeshesRef = useRef([]);
  const gizmoFaceBallVisualsRef = useRef([]);
  const gizmoTiltBarMatsRef = useRef({ x: null, z: null });
  const gizmoPivotWorldRef = useRef([0, 0, 0]);
  const gizmoFootSizeRef = useRef([1, 1, 1]);
  const hasWebglRendererRef = useRef(false);
  const hoveredFaceIdRef = useRef('');
  const activeFaceIdRef = useRef('');
  const isDraggingGizmoRef = useRef(false);
  const gizmoYawRadRef = useRef(0);
  const gizmoHandleFrontTolRef = useRef(0.22);
  const cursorRef = useRef(null);
  const cameraRef = useRef(null);
  const controlsRef = useRef(null);
  const gridRef = useRef(null);
  const shadowGroundRef = useRef(null);
  const keyLightRef = useRef(null);
  const maxAnisotropyRef = useRef(8);
  const modelBaseSizeRef = useRef({ width: 1.4, height: 1.4, depth: 1.4 });
  const framedModeKeyRef = useRef('');
  const resizeCanvasRef = useRef(null);
  const heightRef = useRef(height);
  heightRef.current = height;
  const fillHeightRef = useRef(fillHeight);
  fillHeightRef.current = fillHeight;
  const autoRotateRef = useRef(autoRotate);
  autoRotateRef.current = autoRotate;
  const autoRotateSpeedRef = useRef(autoRotateSpeed);
  autoRotateSpeedRef.current = autoRotateSpeed;
  const autoRotateResumeDelayRef = useRef(autoRotateResumeDelayMs);
  autoRotateResumeDelayRef.current = autoRotateResumeDelayMs;
  const autoRotateDesiredRef = useRef(Boolean(autoRotate));
  const autoRotatePausedByUserRef = useRef(false);
  const autoRotateResumeTimerRef = useRef(null);
  const isometricFocusRef = useRef(isometricFocus);
  isometricFocusRef.current = isometricFocus;
  const [gizmoStatusText, setGizmoStatusText] = useState('');
  const [axisGuideState, setAxisGuideState] = useState({ faceId: '', mode: '' });
  const [modelBoundsVersion, setModelBoundsVersion] = useState(0);
  const [webglError, setWebglError] = useState('');
  const [webglNoticeDismissed, setWebglNoticeDismissed] = useState(false);
  const [webglRetryNonce, setWebglRetryNonce] = useState(0);
  const [ghostMeshVersion, setGhostMeshVersion] = useState(0);
  const [hoveredSibling, setHoveredSibling] = useState(null);
  const hoveredSiblingRef = useRef(null);
  hoveredSiblingRef.current = hoveredSibling;
  const [modelStatus, setModelStatus] = useState('idle'); // 'idle' | 'loading' | 'ready' | 'error'
  const [modelErrorMsg, setModelErrorMsg] = useState('');
  const [dblClickFocusTick, setDblClickFocusTick] = useState(0);

  const onModelBoundsMeasuredRef = useRef(onModelBoundsMeasured);
  onModelBoundsMeasuredRef.current = onModelBoundsMeasured;
  const onModelClickRef = useRef(onModelClick);
  onModelClickRef.current = onModelClick;
  const onTransformStartRef = useRef(onTransformStart);
  onTransformStartRef.current = onTransformStart;
  const onTransformChangeRef = useRef(onTransformChange);
  onTransformChangeRef.current = onTransformChange;
  const onSelectSiblingRef = useRef(onSelectSibling);
  onSelectSiblingRef.current = onSelectSibling;
  const liveTransformRef = useRef(liveTransform);
  liveTransformRef.current = liveTransform;
  const showEditGizmoRef = useRef(showEditGizmo);
  showEditGizmoRef.current = showEditGizmo;
  const showLandBoundsRef = useRef(showLandBounds);
  showLandBoundsRef.current = showLandBounds;
  const cameraFocusRef = useRef(cameraFocus);
  cameraFocusRef.current = cameraFocus;
  const captureSnapshotPropRef = useRef(captureSnapshotRef);
  captureSnapshotPropRef.current = captureSnapshotRef;
  const maxSafeScaleRef = useRef(maxSafeScale);
  maxSafeScaleRef.current = maxSafeScale;
  const moveRangesRef = useRef(moveRanges);
  moveRangesRef.current = moveRanges;
  const sculptureRef = useRef(sculpture);
  sculptureRef.current = sculpture;
  const unitSystemRef = useRef(unitSystem);
  unitSystemRef.current = unitSystem;
  const wrapRef = useRef(null);
  const calloutSvgRef = useRef(null);
  const calloutPillElsRef = useRef(new Map());
  const calloutLineElsRef = useRef(new Map());
  const artAnchorsRef = useRef([]);
  const lastCalloutSigRef = useRef('');
  const effectiveShowCallouts = Boolean(showArtworkCallouts && !minimalMobileHud && sculpture?.title);
  const effectiveShowCalloutsRef = useRef(effectiveShowCallouts);
  effectiveShowCalloutsRef.current = effectiveShowCallouts;

  useEffect(() => {
    const host = hostRef.current;
    if (!host) return undefined;

    const gpuBudget = resolveWebGlRendererBudget({ role: 'sculpture-viewer' });
    let renderer;
    try {
      renderer = new THREE.WebGLRenderer({ antialias: gpuBudget.antialias });
    } catch (err) {
      hasWebglRendererRef.current = false;
      setWebglError(err?.message || 'Error creating WebGL context.');
      setWebglNoticeDismissed(false);
      trackTelemetryEvent('webgl_context_event', {
        phase: 'create_failed',
        surface: 'sculpture_viewer'
      });
      return undefined;
    }
    hasWebglRendererRef.current = true;
    setWebglError('');
    setWebglNoticeDismissed(false);

    const onWebglContextLost = (ev) => {
      ev.preventDefault();
      hasWebglRendererRef.current = false;
      setWebglError('WebGL context lost while viewing 3D model.');
      setWebglNoticeDismissed(false);
      trackTelemetryEvent('webgl_context_event', {
        phase: 'lost',
        surface: 'sculpture_viewer'
      });
      flushTelemetry({ useBeacon: true });
    };
    const onWebglContextRestored = () => {
      hasWebglRendererRef.current = true;
      setWebglError('');
      setWebglNoticeDismissed(false);
      trackTelemetryEvent('webgl_context_event', {
        phase: 'restored',
        surface: 'sculpture_viewer'
      });
    };
    renderer.domElement.addEventListener('webglcontextlost', onWebglContextLost, false);
    renderer.domElement.addEventListener('webglcontextrestored', onWebglContextRestored, false);

    const scene = new THREE.Scene();
    scene.background = new THREE.Color('#090d18');

    const measureViewport = () => {
      const w = Math.max(220, host.clientWidth || Math.min(640, (window.innerWidth || 640) - 48));
      const fallbackH = typeof heightRef.current === 'number' ? heightRef.current : 320;
      const h = fillHeightRef.current
        ? Math.max(220, host.clientHeight || fallbackH)
        : Math.max(160, fallbackH);
      return { w, h };
    };

    const { w: initWidth, h: initHeight } = measureViewport();
    const initFov = isometricFocusRef.current ? ISOMETRIC_PREVIEW_FOV_DEG : 42;
    const camera = new THREE.PerspectiveCamera(initFov, initWidth / initHeight, 0.02, 800);
    camera.position.set(2.4, 1.8, 2.4);

    renderer.setPixelRatio(gpuBudget.pixelRatio);
    renderer.setSize(initWidth, initHeight, false);
    renderer.domElement.style.display = 'block';
    renderer.domElement.style.width = '100%';
    renderer.domElement.style.maxWidth = '100%';
    renderer.domElement.style.height = fillHeightRef.current ? '100%' : `${initHeight}px`;
    renderer.outputColorSpace = MODEL_RENDER_CONTINUITY.colorSpace;
    renderer.shadowMap.enabled = true;
    renderer.shadowMap.type = THREE.PCFSoftShadowMap;
    renderer.toneMapping = MODEL_RENDER_CONTINUITY.toneMapping;
    renderer.toneMappingExposure = MODEL_RENDER_CONTINUITY.toneMappingExposure;
    maxAnisotropyRef.current = Math.min(
      renderer.capabilities?.getMaxAnisotropy?.() || gpuBudget.maxAnisotropy,
      gpuBudget.maxAnisotropy
    );
    host.appendChild(renderer.domElement);

    const pmremGenerator = new THREE.PMREMGenerator(renderer);
    const roomEnv = new RoomEnvironment();
    const envRT = pmremGenerator.fromScene(roomEnv, 0.04);
    roomEnv.dispose();
    scene.environment = envRT.texture;

    const controls = new OrbitControls(camera, renderer.domElement);
    controls.enableDamping = true;
    controls.dampingFactor = 0.08;
    controls.enablePan = true;
    controls.screenSpacePanning = true;
    controls.zoomSpeed = 1.2;
    controls.minDistance = 0.12;
    controls.maxDistance = 360;
    controls.autoRotate = Boolean(autoRotateRef.current);
    controls.autoRotateSpeed =
      Number(autoRotateSpeedRef.current) > 0 ? Number(autoRotateSpeedRef.current) : 1.4;

    const clearAutoRotateResumeTimer = () => {
      if (autoRotateResumeTimerRef.current) {
        clearTimeout(autoRotateResumeTimerRef.current);
        autoRotateResumeTimerRef.current = null;
      }
    };
    const onControlsStart = () => {
      clearAutoRotateResumeTimer();
      autoRotatePausedByUserRef.current = true;
      controls.autoRotate = false;
    };
    const onControlsEnd = () => {
      clearAutoRotateResumeTimer();
      const delayMs = Math.max(0, Number(autoRotateResumeDelayRef.current ?? 2000));
      if (!autoRotateDesiredRef.current) {
        autoRotatePausedByUserRef.current = false;
        return;
      }
      if (delayMs <= 0) {
        autoRotatePausedByUserRef.current = false;
        if (!isDraggingGizmoRef.current) {
          controls.autoRotate = true;
        }
        return;
      }
      autoRotateResumeTimerRef.current = setTimeout(() => {
        autoRotateResumeTimerRef.current = null;
        autoRotatePausedByUserRef.current = false;
        if (autoRotateDesiredRef.current && !isDraggingGizmoRef.current) {
          controls.autoRotate = true;
        }
      }, delayMs);
    };
    controls.addEventListener('start', onControlsStart);
    controls.addEventListener('end', onControlsEnd);

    scene.add(
      new THREE.HemisphereLight(
        MODEL_RENDER_CONTINUITY.hemiSkyColor,
        MODEL_RENDER_CONTINUITY.hemiGroundColor,
        MODEL_RENDER_CONTINUITY.hemiIntensity
      )
    );
    const keyLight = new THREE.DirectionalLight(
      MODEL_RENDER_CONTINUITY.keyColor,
      MODEL_RENDER_CONTINUITY.keyIntensity
    );
    keyLight.position.set(...MODEL_RENDER_CONTINUITY.keyPosition);
    keyLight.castShadow = true;
    keyLight.shadow.mapSize.set(gpuBudget.shadowMapSize, gpuBudget.shadowMapSize);
    keyLight.shadow.camera.near = 0.5;
    keyLight.shadow.camera.far = 220;
    keyLight.shadow.camera.left = -8;
    keyLight.shadow.camera.right = 8;
    keyLight.shadow.camera.top = 8;
    keyLight.shadow.camera.bottom = -8;
    keyLight.shadow.bias = -0.0005;
    scene.add(keyLight);
    scene.add(keyLight.target);
    const fillLight = new THREE.DirectionalLight(
      MODEL_RENDER_CONTINUITY.fillColor,
      MODEL_RENDER_CONTINUITY.fillIntensity
    );
    fillLight.position.set(...MODEL_RENDER_CONTINUITY.fillPosition);
    scene.add(fillLight);
    const rimLight = new THREE.DirectionalLight(
      MODEL_RENDER_CONTINUITY.rimColor,
      MODEL_RENDER_CONTINUITY.rimIntensity
    );
    rimLight.position.set(...MODEL_RENDER_CONTINUITY.rimPosition);
    scene.add(rimLight);

    const grid = new THREE.GridHelper(6, 24, 0x00f5d4, 0x1e2842);
    grid.position.y = -0.02;
    scene.add(grid);

    const shadowGround = new THREE.Mesh(
      new THREE.PlaneGeometry(8, 8),
      new THREE.ShadowMaterial({ opacity: 0.45 })
    );
    shadowGround.rotation.x = -Math.PI / 2;
    shadowGround.position.y = -0.019;
    shadowGround.receiveShadow = true;
    scene.add(shadowGround);

    const modelPivot = new THREE.Group();
    const modelRotator = new THREE.Group();
    modelRotator.rotation.order = 'YXZ';
    const modelContent = new THREE.Group();
    modelRotator.add(modelContent);
    modelPivot.add(modelRotator);
    scene.add(modelPivot);

    const landOverlay = new THREE.Group();
    scene.add(landOverlay);

    const siblingOverlay = new THREE.Group();
    scene.add(siblingOverlay);

    const siblingGhostGroup = new THREE.Group();
    scene.add(siblingGhostGroup);
    const siblingGhostEntries = siblingGhostEntriesRef.current;

    const gizmoOverlay = new THREE.Group();
    scene.add(gizmoOverlay);

    const axisGuideOverlay = new THREE.Group();
    axisGuideOverlay.renderOrder = 6;
    scene.add(axisGuideOverlay);

    const cursorMesh = new THREE.Mesh(
      new THREE.BoxGeometry(VOXEL_STEP * 1.1, VOXEL_STEP * 1.1, VOXEL_STEP * 1.1),
      new THREE.MeshBasicMaterial({ color: 0xff3e7f, wireframe: true })
    );
    cursorMesh.visible = false;
    scene.add(cursorMesh);

    groupRef.current = modelPivot;
    modelRotatorRef.current = modelRotator;
    modelContentRef.current = modelContent;
    landOverlayRef.current = landOverlay;
    siblingOverlayRef.current = siblingOverlay;
    siblingGhostGroupRef.current = siblingGhostGroup;
    gizmoOverlayRef.current = gizmoOverlay;
    axisGuideOverlayRef.current = axisGuideOverlay;
    cursorRef.current = cursorMesh;
    cameraRef.current = camera;
    controlsRef.current = controls;
    gridRef.current = grid;
    shadowGroundRef.current = shadowGround;
    keyLightRef.current = keyLight;

    const captureCleanSnapshot = () => {
      if (!hasWebglRendererRef.current || !modelContent || modelContent.children.length === 0) {
        return '';
      }
      const hiddenRestore = [];
      const hideTemp = (obj) => {
        if (obj && obj.visible) {
          hiddenRestore.push(obj);
          obj.visible = false;
        }
      };
      hideTemp(gizmoOverlay);
      hideTemp(axisGuideOverlay);
      hideTemp(cursorMesh);
      if (cameraFocusRef.current !== 'land') {
        hideTemp(landOverlay);
        hideTemp(siblingOverlay);
      }
      let dataUrl = '';
      try {
        renderer.render(scene, camera);
        const raw = renderer.domElement.toDataURL('image/png');
        if (raw && raw.startsWith('data:image/')) {
          dataUrl = raw;
        }
      } catch {
        dataUrl = '';
      } finally {
        for (const obj of hiddenRestore) {
          obj.visible = true;
        }
        try {
          renderer.render(scene, camera);
        } catch {
          // ignore restore render errors on torn-down contexts
        }
      }
      return dataUrl;
    };
    if (captureSnapshotPropRef.current) {
      captureSnapshotPropRef.current.current = captureCleanSnapshot;
    }

    // Interactive 3D Artwork Gizmo Pointer Dragging + Clickable Scene Ghost Selection
    const raycaster = new THREE.Raycaster();
    const pointerNdc = new THREE.Vector2();
    const dragPlane = new THREE.Plane();
    const hitPoint = new THREE.Vector3();
    let dragState = null;
    let pendingGhostClick = null;
    let pendingModelClick = null;

    const toNdc = (evt) => {
      const rect = renderer.domElement.getBoundingClientRect();
      if (rect.width <= 0 || rect.height <= 0) return false;
      pointerNdc.x = ((evt.clientX - rect.left) / rect.width) * 2 - 1;
      pointerNdc.y = -((evt.clientY - rect.top) / rect.height) * 2 + 1;
      return true;
    };

    const getGizmoCursor = (role) => {
      if (role === 'scale') return 'nwse-resize';
      if (role === 'move' || role === 'face') return 'move';
      if (role === 'face-axis' || role === 'rotate') return 'grab';
      if (role === 'tilt' || role === 'height') return 'ns-resize';
      return '';
    };

    const syncFaceHighlightOpacity = () => {
      const faceMeshes = gizmoFaceMeshesRef.current;
      const activeId = activeFaceIdRef.current;
      const hoverId = hoveredFaceIdRef.current;
      if (faceMeshes && faceMeshes.length > 0) {
        for (const mesh of faceMeshes) {
          const fid = mesh?.userData?.gizmoFace?.id || '';
          if (!mesh?.material) continue;
          mesh.material.opacity =
            activeId && fid === activeId ? 0.24 : hoverId && fid === hoverId ? 0.14 : 0;
        }
      }
      const ballVisuals = gizmoFaceBallVisualsRef.current;
      if (ballVisuals && ballVisuals.length > 0) {
        for (const entry of ballVisuals) {
          const isAct = Boolean(activeId && entry.faceId === activeId);
          const isHov = Boolean(hoverId && entry.faceId === hoverId);
          const s = isAct ? 1.24 : isHov ? 1.15 : 1;
          entry.ball?.scale?.setScalar?.(s);
          entry.cone?.scale?.setScalar?.(s);
        }
      }
    };

    const resolveFaceBallWorldOrigin = (face, fallbackPt) => {
      const entry = (gizmoFaceBallVisualsRef.current || []).find((e) => e.faceId === face?.id);
      if (entry?.ball && typeof entry.ball.getWorldPosition === 'function') {
        const v = new THREE.Vector3();
        entry.ball.getWorldPosition(v);
        return [v.x, v.y, v.z];
      }
      return [
        Number(fallbackPt?.x ?? fallbackPt?.[0] ?? 0),
        Number(fallbackPt?.y ?? fallbackPt?.[1] ?? 0),
        Number(fallbackPt?.z ?? fallbackPt?.[2] ?? 0)
      ];
    };

    const clearAxisGuide = () => {
      if (!axisGuideSigRef.current && axisGuideOverlay.children.length === 0) return;
      clearGroup(axisGuideOverlay);
      axisGuideSigRef.current = '';
      setAxisGuideState((prev) => (prev.faceId || prev.mode ? { faceId: '', mode: '' } : prev));
    };

    const showAxisGuide = ({
      mode = 'hover',
      face,
      axisDir,
      originPos,
      startDx = 0,
      startDy = 0,
      startDz = 0
    }) => {
      const faceId = face?.id || '';
      if (!faceId) {
        clearAxisGuide();
        return;
      }
      const sig = `${mode}:${faceId}:${originPos[0].toFixed(2)},${originPos[1].toFixed(2)},${originPos[2].toFixed(2)}`;
      if (axisGuideSigRef.current === sig) return;

      clearGroup(axisGuideOverlay);
      axisGuideSigRef.current = sig;
      setAxisGuideState((prev) =>
        prev.faceId === faceId && prev.mode === mode ? prev : { faceId, mode }
      );

      const footSize = gizmoFootSizeRef.current || [1, 1, 1];
      const maxSpan = Math.max(footSize[0], footSize[1], footSize[2], 0.35);
      const refSpan = Math.max(0.35, Math.min(footSize[0], footSize[1], footSize[2]));
      const isDrag = mode === 'drag';

      const span = computeFaceAxisGuideSpan({
        axisDir,
        originPos,
        startDx,
        startDy,
        startDz,
        moveRanges: moveRangesRef.current,
        fallbackHalfLen: Math.max(1.2, maxSpan * 1.4),
        maxHalfLen: isDrag ? 28 : Math.max(1.1, maxSpan * 0.95)
      });
      if (span.length < 0.05) return;

      const dirVec = new THREE.Vector3(
        span.axisDir[0],
        span.axisDir[1],
        span.axisDir[2]
      ).normalize();
      const upVec = new THREE.Vector3(0, 1, 0);
      const railQuat = new THREE.Quaternion().setFromUnitVectors(upVec, dirVec);
      const coreR = Math.max(0.008, Math.min(0.052, refSpan * (isDrag ? 0.015 : 0.01)));
      const haloR = coreR * (isDrag ? 3.2 : 2.3);

      // 1) Subtle depth-independent through-model filament so the travel rail stays readable behind geometry
      const ghostGeo = new THREE.BufferGeometry().setFromPoints([
        new THREE.Vector3(span.startPoint[0], span.startPoint[1], span.startPoint[2]),
        new THREE.Vector3(span.endPoint[0], span.endPoint[1], span.endPoint[2])
      ]);
      const ghostLine = new THREE.Line(
        ghostGeo,
        new THREE.LineBasicMaterial({
          color: 0xff4d7d,
          transparent: true,
          opacity: isDrag ? 0.56 : 0.24,
          depthTest: false,
          depthWrite: false
        })
      );
      ghostLine.renderOrder = 6;
      axisGuideOverlay.add(ghostLine);

      // 2) Soft glowing outer neon halo tube along the exact movement rail
      const haloMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(haloR, haloR, span.length, 14, 1, true),
        new THREE.MeshBasicMaterial({
          color: 0xff3b6e,
          transparent: true,
          opacity: isDrag ? 0.3 : 0.14,
          depthWrite: false,
          side: THREE.DoubleSide
        })
      );
      haloMesh.position.set(span.midpoint[0], span.midpoint[1], span.midpoint[2]);
      haloMesh.quaternion.copy(railQuat);
      haloMesh.renderOrder = 7;
      axisGuideOverlay.add(haloMesh);

      // 3) Crisp bright inner laser core beam
      const coreMesh = new THREE.Mesh(
        new THREE.CylinderGeometry(coreR, coreR, span.length, 10),
        new THREE.MeshBasicMaterial({
          color: isDrag ? 0xfff0f5 : 0xff6b93,
          transparent: true,
          opacity: isDrag ? 0.96 : 0.6,
          depthWrite: false
        })
      );
      coreMesh.position.set(span.midpoint[0], span.midpoint[1], span.midpoint[2]);
      coreMesh.quaternion.copy(railQuat);
      coreMesh.renderOrder = 8;
      axisGuideOverlay.add(coreMesh);

      if (isDrag) {
        // 4) Cyan start-origin ring at t = 0 so users see exact displacement from where the drag began
        const ringR = Math.max(0.045, Math.min(0.24, refSpan * 0.08));
        const originRing = new THREE.Mesh(
          new THREE.TorusGeometry(ringR, coreR * 0.95, 10, 24),
          new THREE.MeshBasicMaterial({
            color: 0x00f5d4,
            transparent: true,
            opacity: 0.92,
            depthWrite: false
          })
        );
        originRing.position.set(span.origin[0], span.origin[1], span.origin[2]);
        originRing.quaternion.setFromUnitVectors(new THREE.Vector3(0, 0, 1), dirVec);
        originRing.renderOrder = 9;
        axisGuideOverlay.add(originRing);

        // 5) Directional end-cap cones marking forward (+) and backward (-) travel limits
        const coneR = coreR * 3.8;
        const coneH = coneR * 2.5;
        const coneMat = new THREE.MeshBasicMaterial({
          color: 0xff4d7d,
          transparent: true,
          opacity: 0.9,
          depthWrite: false
        });
        if (span.maxT > 0.25) {
          const fwdCone = new THREE.Mesh(new THREE.ConeGeometry(coneR, coneH, 10), coneMat);
          fwdCone.position.set(span.endPoint[0], span.endPoint[1], span.endPoint[2]);
          fwdCone.quaternion.copy(railQuat);
          fwdCone.renderOrder = 8;
          axisGuideOverlay.add(fwdCone);
        }
        if (span.minT < -0.25) {
          const backCone = new THREE.Mesh(new THREE.ConeGeometry(coneR, coneH, 10), coneMat);
          backCone.position.set(span.startPoint[0], span.startPoint[1], span.startPoint[2]);
          backCone.quaternion.setFromUnitVectors(upVec, dirVec.clone().negate());
          backCone.renderOrder = 8;
          axisGuideOverlay.add(backCone);
        }
      }
    };

    const pickGizmoFaceHit = () => {
      const faceTargets = gizmoFaceMeshesRef.current;
      if (!faceTargets || faceTargets.length === 0) return null;
      const faceHits = raycaster.intersectObjects(faceTargets, false);
      const yawRad = gizmoYawRadRef.current || 0;
      for (const hit of faceHits) {
        const face = hit?.object?.userData?.gizmoFace;
        if (!face) continue;
        const worldNormal = computeFaceWorldNormal(face.localNormal, yawRad);
        if (isFaceFacingCamera(worldNormal, hit.point, camera.position)) {
          return { hit, face, worldNormal };
        }
      }
      return null;
    };

    const pickGizmoInteraction = () => {
      const targets = gizmoHitMeshesRef.current;
      const handleHits = targets && targets.length > 0 ? raycaster.intersectObjects(targets, false) : [];
      const yawRad = gizmoYawRadRef.current || 0;
      const tiltSel = selectPerpendicularTiltBars(
        camera.position,
        gizmoPivotWorldRef.current,
        yawRad
      );

      let handleHit = null;
      let handleRole = '';
      const ballWorldPos = new THREE.Vector3();
      for (const candidate of handleHits) {
        const ud = candidate?.object?.userData;
        const role = ud?.gizmoRole || '';
        if (!role) continue;
        if ((role === 'face-axis' || role === 'face') && ud?.gizmoFace) {
          const worldNormal = computeFaceWorldNormal(ud.gizmoFace.localNormal, yawRad);
          if (typeof candidate.object.getWorldPosition === 'function') {
            candidate.object.getWorldPosition(ballWorldPos);
          } else {
            ballWorldPos.copy(candidate.point);
          }
          if (!isFaceFacingCamera(worldNormal, ballWorldPos, camera.position, -0.05)) {
            continue;
          }
          handleHit = candidate;
          handleRole = role;
          break;
        }
        if (role === 'tilt') {
          const localAxis = ud?.tiltLocalAxis === 'z' ? 'z' : 'x';
          if (localAxis === 'x' && !tiltSel.isXActive) continue;
          if (localAxis === 'z' && !tiltSel.isZActive) continue;
        }
        handleHit = candidate;
        handleRole = role;
        break;
      }

      const faceHit = onTransformChangeRef.current ? pickGizmoFaceHit() : null;

      const wrapHandlePick = (h, r) => {
        if (r === 'face' && h?.object?.userData?.gizmoFace) {
          const face = h.object.userData.gizmoFace;
          const worldNormal = computeFaceWorldNormal(face.localNormal, yawRad);
          return { kind: 'face', faceHit: { hit: h, face, worldNormal } };
        }
        return { kind: 'handle', role: r, hit: h };
      };

      if (handleRole && faceHit) {
        // Front/edge handles (and front red face balls) take priority; occluded back-side handles behind a front face do NOT bleed through
        const frontTol = Math.max(0.08, Number(gizmoHandleFrontTolRef.current || 0.22));
        if (handleHit.distance <= faceHit.hit.distance + frontTol) {
          return wrapHandlePick(handleHit, handleRole);
        }
        return { kind: 'face', faceHit };
      }
      if (handleRole) {
        return wrapHandlePick(handleHit, handleRole);
      }
      if (faceHit) {
        return { kind: 'face', faceHit };
      }
      return null;
    };

    const pickSiblingGhostHit = () => {
      if (!showLandBoundsRef.current) return null;
      const ghostTargets = siblingHitMeshesRef.current;
      if (!ghostTargets || ghostTargets.length === 0) return null;
      const ghostHits = raycaster.intersectObjects(ghostTargets, false);
      const ud = ghostHits?.[0]?.object?.userData;
      if (!ud?.siblingId) return null;
      return {
        id: ud.siblingId,
        title: ud.siblingTitle || 'Artwork',
        canEdit: Boolean(ud.canEdit)
      };
    };

    const updateHoveredSibling = (nextHover) => {
      const prev = hoveredSiblingRef.current;
      if (
        (prev?.id || '') === (nextHover?.id || '') &&
        Boolean(prev?.canEdit) === Boolean(nextHover?.canEdit)
      ) {
        return;
      }
      hoveredSiblingRef.current = nextHover;
      setHoveredSibling(nextHover);
    };

    const onPointerDown = (evt) => {
      pendingGhostClick = null;
      pendingModelClick = null;
      if (evt.pointerType !== 'touch' && evt.button !== 0) return;
      if (!toNdc(evt)) return;
      raycaster.setFromCamera(pointerNdc, camera);

      // 1) Gizmo handles (front/visible) & draggable box faces / red face balls take top priority over OrbitControls
      if (showEditGizmoRef.current && onTransformChangeRef.current) {
        const picked = pickGizmoInteraction();
        if (picked?.kind === 'handle') {
          const hit = picked.hit;
          const role = picked.role;
          evt.preventDefault();
          evt.stopImmediatePropagation();
          evt.stopPropagation();
          onTransformStartRef.current?.(role);
          const lt = liveTransformRef.current || {};
          const savedRot = extractSculptureRotation(sculptureRef.current);
          const startDx = Number(lt.dx || 0);
          const startDy = Math.max(0, Number(lt.dy || 0));
          const startDz = Number(lt.dz || 0);
          const startYaw = lt.yaw !== undefined ? Number(lt.yaw) : savedRot.yaw;
          const startPitch = lt.pitch !== undefined ? Number(lt.pitch) : savedRot.pitch;
          const startRoll = lt.roll !== undefined ? Number(lt.roll) : savedRot.roll;
          const startScale = Math.max(
            0.001,
            Number(lt.scale ?? extractSculptureScale(sculptureRef.current) ?? 1)
          );
          const baseX = showLandBoundsRef.current ? Number(lt.baseX || 0) : 0;
          const baseZ = showLandBoundsRef.current ? Number(lt.baseZ || 0) : 0;
          const pivotX = showLandBoundsRef.current ? baseX + startDx : 0;
          const pivotY = showLandBoundsRef.current ? startDy : 0;
          const pivotZ = showLandBoundsRef.current ? baseZ + startDz : 0;

          let tiltMeta = null;
          let faceAxisMeta = null;
          if (role === 'face-axis' && hit?.object?.userData?.gizmoFace) {
            const face = hit.object.userData.gizmoFace;
            const camDir = new THREE.Vector3();
            camera.getWorldDirection(camDir);
            const axisSpec = computeFaceAxisDragSpec({
              face,
              yawRad: gizmoYawRadRef.current || 0,
              hitPoint: hit.point,
              cameraPos: camera.position,
              cameraDir: camDir
            });
            dragPlane.setFromNormalAndCoplanarPoint(
              new THREE.Vector3(axisSpec.normal[0], axisSpec.normal[1], axisSpec.normal[2]),
              new THREE.Vector3(axisSpec.point[0], axisSpec.point[1], axisSpec.point[2])
            );
            faceAxisMeta = {
              ...axisSpec,
              startClientX: evt.clientX,
              startClientY: evt.clientY
            };
            const guideOrigin = resolveFaceBallWorldOrigin(face, hit.point);
            showAxisGuide({
              mode: 'drag',
              face,
              axisDir: axisSpec.axisDir,
              originPos: guideOrigin,
              startDx,
              startDy,
              startDz
            });
          } else if (role === 'tilt') {
            clearAxisGuide();
            const yawRad = gizmoYawRadRef.current || 0;
            const tiltSel = selectPerpendicularTiltBars(
              camera.position,
              [pivotX, pivotY, pivotZ],
              yawRad
            );
            const localAxis = hit?.object?.userData?.tiltLocalAxis === 'z' ? 'z' : 'x';
            const barAxisWorld = localAxis === 'z' ? tiltSel.axisZWorld : tiltSel.axisXWorld;
            const barWorldPos = new THREE.Vector3();
            hit.object.getWorldPosition(barWorldPos);
            const footSize = gizmoFootSizeRef.current || [1, 1, 1];
            const barOffsetFromCenter = [
              barWorldPos.x - pivotX,
              barWorldPos.y - (pivotY + footSize[1] / 2),
              barWorldPos.z - pivotZ
            ];
            const horizDist = Math.hypot(barOffsetFromCenter[0], barOffsetFromCenter[2]);
            const tiltRadiusMeters = Math.max(0.35, Math.hypot(footSize[1] / 2, horizDist));
            // Camera-facing vertical plane passing through the grabbed bar: always perpendicular to gaze
            dragPlane.setFromNormalAndCoplanarPoint(
              new THREE.Vector3(tiltSel.camViewXZ[0], 0, tiltSel.camViewXZ[2]),
              hit.point.clone()
            );
            tiltMeta = {
              barAxisWorld,
              barOffsetFromCenter,
              camViewXZ: tiltSel.camViewXZ,
              tiltRadiusMeters
            };
          } else if (role === 'height') {
            clearAxisGuide();
            const camDir = new THREE.Vector3();
            camera.getWorldDirection(camDir);
            camDir.y = 0;
            if (camDir.lengthSq() < 1e-4) camDir.set(0, 0, 1);
            camDir.normalize();
            dragPlane.setFromNormalAndCoplanarPoint(
              camDir,
              new THREE.Vector3(pivotX, hit.point.y, pivotZ)
            );
          } else {
            clearAxisGuide();
            dragPlane.setFromNormalAndCoplanarPoint(
              new THREE.Vector3(0, 1, 0),
              new THREE.Vector3(pivotX, role === 'move' ? hit.point.y : pivotY, pivotZ)
            );
          }

          const startPt = new THREE.Vector3();
          if (!raycaster.ray.intersectPlane(dragPlane, startPt)) {
            startPt.copy(hit.point);
          }

          const startDist = Math.hypot(startPt.x - pivotX, startPt.z - pivotZ);
          const startAngle = Math.atan2(startPt.x - pivotX, startPt.z - pivotZ);

          dragState = {
            pointerId: evt.pointerId,
            role,
            startDx,
            startDy,
            startDz,
            startYaw,
            startPitch,
            startRoll,
            startScale,
            pivotX,
            pivotY,
            pivotZ,
            startPt: startPt.clone(),
            startDist: Math.max(0.15, startDist),
            startAngle,
            tiltMeta,
            faceAxisMeta
          };

          isDraggingGizmoRef.current = true;
          activeFaceIdRef.current = faceAxisMeta?.faceId || '';
          hoveredFaceIdRef.current = faceAxisMeta?.faceId || '';
          syncFaceHighlightOpacity();
          controls.enabled = false;
          controls.autoRotate = false;
          try {
            renderer.domElement.setPointerCapture(evt.pointerId);
          } catch {
            // ignore if unsupported in headless env
          }
          renderer.domElement.style.cursor =
            role === 'rotate' || role === 'face-axis' ? 'grabbing' : getGizmoCursor(role);
          const uSys = unitSystemRef.current;
          setGizmoStatusText(
            role === 'scale'
              ? `Scaling: ${startScale.toFixed(2)}×`
              : role === 'tilt'
              ? `Tilting: Pitch ${Math.round(startPitch)}° · Roll ${Math.round(startRoll)}°`
              : role === 'face-axis' && faceAxisMeta
              ? faceAxisMeta.isVertical
                ? `Moving Up / Down: Y ${formatShortLength(startDy, uSys, { decimals: 2 })}`
                : faceAxisMeta.faceId === 'left' || faceAxisMeta.faceId === 'right'
                ? `Moving Left / Right: X ${formatShortLength(startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(startDz, uSys, { decimals: 1 })}`
                : `Moving Forward / Back: X ${formatShortLength(startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(startDz, uSys, { decimals: 1 })}`
              : role === 'move'
              ? `Moving: X ${formatShortLength(startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(startDz, uSys, { decimals: 1 })}`
              : role === 'rotate'
              ? `Rotating: ${Math.round(startYaw)}°`
              : `Height: ${formatShortLength(startDy, uSys, { decimals: 2 })}`
          );
          return;
        }

        // 1b) Direct dragging on any of the 6 box faces/planes moves the model itself (not the camera/scene)
        if (picked?.kind === 'face') {
          clearAxisGuide();
          const faceHit = picked.faceHit;
          evt.preventDefault();
          evt.stopImmediatePropagation();
          evt.stopPropagation();
          onTransformStartRef.current?.('face');
          const lt = liveTransformRef.current || {};
          const startDx = Number(lt.dx || 0);
          const startDy = Math.max(0, Number(lt.dy || 0));
          const startDz = Number(lt.dz || 0);
          const camDir = new THREE.Vector3();
          camera.getWorldDirection(camDir);

          const planeSpec = computeFaceDragPlaneSpec({
            face: faceHit.face,
            yawRad: gizmoYawRadRef.current || 0,
            hitPoint: faceHit.hit.point,
            cameraDir: camDir
          });
          dragPlane.setFromNormalAndCoplanarPoint(
            new THREE.Vector3(planeSpec.normal[0], planeSpec.normal[1], planeSpec.normal[2]),
            new THREE.Vector3(planeSpec.point[0], planeSpec.point[1], planeSpec.point[2])
          );

          const startPt = new THREE.Vector3();
          if (!raycaster.ray.intersectPlane(dragPlane, startPt)) {
            startPt.copy(faceHit.hit.point);
          }

          dragState = {
            pointerId: evt.pointerId,
            role: 'face',
            faceId: faceHit.face.id,
            faceAxis: planeSpec.axis,
            faceLabel: faceHit.face.label,
            startDx,
            startDy,
            startDz,
            startPt: startPt.clone()
          };

          isDraggingGizmoRef.current = true;
          activeFaceIdRef.current = faceHit.face.id;
          hoveredFaceIdRef.current = faceHit.face.id;
          syncFaceHighlightOpacity();
          updateHoveredSibling(null);
          controls.enabled = false;
          controls.autoRotate = false;
          try {
            renderer.domElement.setPointerCapture(evt.pointerId);
          } catch {
            // ignore if unsupported in headless env
          }
          renderer.domElement.style.cursor = 'grabbing';
          const uSys = unitSystemRef.current;
          setGizmoStatusText(
            planeSpec.axis === 'vertical'
              ? `Dragging ${faceHit.face.label}: X ${formatShortLength(startDx, uSys, { decimals: 1 })} · Y ${formatShortLength(startDy, uSys, { decimals: 2 })} · Z ${formatShortLength(startDz, uSys, { decimals: 1 })}`
              : `Dragging ${faceHit.face.label}: X ${formatShortLength(startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(startDz, uSys, { decimals: 1 })}`
          );
          return;
        }
      }

      // 2) Candidate click on an editable scene ghost (still allows camera orbit if dragged >= 6px)
      if (evt.button === 0 && onSelectSiblingRef.current) {
        const ghostHit = pickSiblingGhostHit();
        if (ghostHit?.canEdit) {
          pendingGhostClick = {
            pointerId: evt.pointerId,
            siblingId: ghostHit.id,
            clientX: evt.clientX,
            clientY: evt.clientY
          };
          return;
        }
      }

      // 3) Candidate click directly on the primary 3D model -> opens Modify panel on pointerup (<6px drag)
      if ((evt.pointerType === 'touch' || evt.button === 0) && onModelClickRef.current && groupRef.current) {
        const modelHits = raycaster.intersectObject(groupRef.current, true);
        if (modelHits.length > 0) {
          pendingModelClick = {
            pointerId: evt.pointerId,
            clientX: evt.clientX,
            clientY: evt.clientY
          };
        }
      }
    };

    const onPointerMove = (evt) => {
      if (!toNdc(evt)) return;
      raycaster.setFromCamera(pointerNdc, camera);

      if (!dragState) {
        if (pendingGhostClick) {
          const moved = Math.hypot(
            evt.clientX - pendingGhostClick.clientX,
            evt.clientY - pendingGhostClick.clientY
          );
          if (moved >= 6) pendingGhostClick = null;
        }
        if (pendingModelClick) {
          const moved = Math.hypot(
            evt.clientX - pendingModelClick.clientX,
            evt.clientY - pendingModelClick.clientY
          );
          if (moved >= 6) pendingModelClick = null;
        }
        if (showEditGizmoRef.current) {
          const picked = pickGizmoInteraction();
          if (picked?.kind === 'handle') {
            const hoverFaceObj =
              picked.role === 'face-axis' ? picked.hit?.object?.userData?.gizmoFace || null : null;
            const nextHoverFace = hoverFaceObj?.id || '';
            if (hoveredFaceIdRef.current !== nextHoverFace) {
              hoveredFaceIdRef.current = nextHoverFace;
              syncFaceHighlightOpacity();
            }
            if (hoverFaceObj) {
              const ltHover = liveTransformRef.current || {};
              const hoverAxisDir = computeFaceWorldNormal(
                hoverFaceObj.localNormal,
                gizmoYawRadRef.current || 0
              );
              showAxisGuide({
                mode: 'hover',
                face: hoverFaceObj,
                axisDir: hoverAxisDir,
                originPos: resolveFaceBallWorldOrigin(hoverFaceObj, picked.hit.point),
                startDx: Number(ltHover.dx || 0),
                startDy: Math.max(0, Number(ltHover.dy || 0)),
                startDz: Number(ltHover.dz || 0)
              });
            } else {
              clearAxisGuide();
            }
            updateHoveredSibling(null);
            renderer.domElement.style.cursor = getGizmoCursor(picked.role);
            return;
          }
          if (picked?.kind === 'face') {
            clearAxisGuide();
            if (hoveredFaceIdRef.current !== picked.faceHit.face.id) {
              hoveredFaceIdRef.current = picked.faceHit.face.id;
              syncFaceHighlightOpacity();
            }
            updateHoveredSibling(null);
            renderer.domElement.style.cursor = 'move';
            return;
          }
        }
        clearAxisGuide();
        if (hoveredFaceIdRef.current) {
          hoveredFaceIdRef.current = '';
          syncFaceHighlightOpacity();
        }
        const ghostHit = pickSiblingGhostHit();
        updateHoveredSibling(ghostHit);
        renderer.domElement.style.cursor =
          ghostHit?.canEdit && onSelectSiblingRef.current ? 'pointer' : '';
        return;
      }

      const ranges = moveRangesRef.current;
      const capScale = Math.max(0.2, Number(maxSafeScaleRef.current || 60));

      if (dragState.role === 'face-axis' && dragState.faceAxisMeta) {
        const meta = dragState.faceAxisMeta;
        let planeHit = null;
        if (meta.mode === 'plane') {
          if (!raycaster.ray.intersectPlane(dragPlane, hitPoint)) return;
          planeHit = hitPoint;
        }
        const patch = computeFaceAxisDragTransform({
          axisDir: meta.axisDir,
          mode: meta.mode,
          startDx: dragState.startDx,
          startDy: dragState.startDy,
          startDz: dragState.startDz,
          startPt: dragState.startPt,
          hitPoint: planeHit,
          deltaClientY: evt.clientY - meta.startClientY,
          pullSign: meta.pullSign,
          metersPerPx: meta.metersPerPx,
          moveRanges: ranges
        });
        const uSys = unitSystemRef.current;
        setGizmoStatusText(
          meta.isVertical
            ? `Moving Up / Down: Y ${formatShortLength(patch.dy ?? dragState.startDy, uSys, { decimals: 2 })}`
            : meta.faceId === 'left' || meta.faceId === 'right'
            ? `Moving Left / Right: X ${formatShortLength(patch.dx ?? dragState.startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(patch.dz ?? dragState.startDz, uSys, { decimals: 1 })}`
            : `Moving Forward / Back: X ${formatShortLength(patch.dx ?? dragState.startDx, uSys, { decimals: 1 })} · Z ${formatShortLength(patch.dz ?? dragState.startDz, uSys, { decimals: 1 })}`
        );
        onTransformChangeRef.current?.(patch);
        return;
      }

      if (!raycaster.ray.intersectPlane(dragPlane, hitPoint)) return;

      if (dragState.role === 'scale') {
        const curDist = Math.hypot(hitPoint.x - dragState.pivotX, hitPoint.z - dragState.pivotZ);
        const ratio = Math.max(0.15, curDist / dragState.startDist);
        const nextScale = Math.max(
          0.001,
          Math.min(capScale, Math.round(dragState.startScale * ratio * 1000) / 1000)
        );
        setGizmoStatusText(`Scaling: ${nextScale.toFixed(2)}×`);
        onTransformChangeRef.current?.({ scale: nextScale });
      } else if (dragState.role === 'move') {
        const deltaX = hitPoint.x - dragState.startPt.x;
        const deltaZ = hitPoint.z - dragState.startPt.z;
        let nextDx = Math.round((dragState.startDx + deltaX) * 100) / 100;
        let nextDz = Math.round((dragState.startDz + deltaZ) * 100) / 100;
        if (ranges) {
          nextDx = Math.max(ranges.minDx, Math.min(ranges.maxDx, nextDx));
          nextDz = Math.max(ranges.minDz, Math.min(ranges.maxDz, nextDz));
        }
        const uSys = unitSystemRef.current;
        setGizmoStatusText(
          `Moving: X ${formatShortLength(nextDx, uSys, { decimals: 1 })} · Z ${formatShortLength(nextDz, uSys, { decimals: 1 })}`
        );
        onTransformChangeRef.current?.({ dx: nextDx, dz: nextDz });
      } else if (dragState.role === 'face') {
        const patch = computeFaceDragTransform({
          axis: dragState.faceAxis,
          startDx: dragState.startDx,
          startDy: dragState.startDy,
          startDz: dragState.startDz,
          startPt: dragState.startPt,
          hitPoint,
          moveRanges: ranges
        });
        const uSys = unitSystemRef.current;
        setGizmoStatusText(
          dragState.faceAxis === 'vertical'
            ? `Dragging ${dragState.faceLabel}: X ${formatShortLength(patch.dx, uSys, { decimals: 1 })} · Y ${formatShortLength(patch.dy, uSys, { decimals: 2 })} · Z ${formatShortLength(patch.dz, uSys, { decimals: 1 })}`
            : `Dragging ${dragState.faceLabel}: X ${formatShortLength(patch.dx, uSys, { decimals: 1 })} · Z ${formatShortLength(patch.dz, uSys, { decimals: 1 })}`
        );
        onTransformChangeRef.current?.(patch);
      } else if (dragState.role === 'tilt' && dragState.tiltMeta) {
        const deltaY = hitPoint.y - dragState.startPt.y;
        const tilted = computeTiltRotationFromDrag({
          startYaw: dragState.startYaw,
          startPitch: dragState.startPitch,
          startRoll: dragState.startRoll,
          barAxisWorld: dragState.tiltMeta.barAxisWorld,
          barOffsetFromCenter: dragState.tiltMeta.barOffsetFromCenter,
          camViewXZ: dragState.tiltMeta.camViewXZ,
          deltaY,
          tiltRadiusMeters: dragState.tiltMeta.tiltRadiusMeters
        });
        setGizmoStatusText(
          `Tilting: Pitch ${Math.round(tilted.pitch)}° · Roll ${Math.round(tilted.roll)}°`
        );
        onTransformChangeRef.current?.({
          yaw: tilted.yaw,
          pitch: tilted.pitch,
          roll: tilted.roll
        });
      } else if (dragState.role === 'rotate') {
        const curAngle = Math.atan2(hitPoint.x - dragState.pivotX, hitPoint.z - dragState.pivotZ);
        const deltaDeg = ((curAngle - dragState.startAngle) * 180) / Math.PI;
        const nextYaw = normalizeYawDeg(dragState.startYaw + deltaDeg);
        setGizmoStatusText(`Rotating: ${nextYaw}°`);
        onTransformChangeRef.current?.({ yaw: nextYaw });
      } else if (dragState.role === 'height') {
        const deltaY = hitPoint.y - dragState.startPt.y;
        const maxDy = ranges ? Math.max(0.5, Number(ranges.maxDy || 12)) : 24;
        const nextDy = Math.max(
          0,
          Math.min(maxDy, Math.round((dragState.startDy + deltaY) * 100) / 100)
        );
        setGizmoStatusText(
          `Height: ${formatShortLength(nextDy, unitSystemRef.current, { decimals: 2 })}`
        );
        onTransformChangeRef.current?.({ dy: nextDy });
      }
    };

    const endDrag = (evt) => {
      if (pendingGhostClick && evt?.type === 'pointerup') {
        const moved = Math.hypot(
          (evt.clientX ?? pendingGhostClick.clientX) - pendingGhostClick.clientX,
          (evt.clientY ?? pendingGhostClick.clientY) - pendingGhostClick.clientY
        );
        const clickedSiblingId = pendingGhostClick.siblingId;
        pendingGhostClick = null;
        if (moved < 6 && clickedSiblingId) {
          onSelectSiblingRef.current?.(clickedSiblingId);
        }
      } else {
        pendingGhostClick = null;
      }
      if (pendingModelClick && evt?.type === 'pointerup') {
        const moved = Math.hypot(
          (evt.clientX ?? pendingModelClick.clientX) - pendingModelClick.clientX,
          (evt.clientY ?? pendingModelClick.clientY) - pendingModelClick.clientY
        );
        pendingModelClick = null;
        if (moved < 6) {
          onModelClickRef.current?.();
        }
      } else {
        pendingModelClick = null;
      }
      if (!dragState) return;
      try {
        renderer.domElement.releasePointerCapture(dragState.pointerId);
      } catch {
        // ignore
      }
      dragState = null;
      isDraggingGizmoRef.current = false;
      activeFaceIdRef.current = '';
      clearAxisGuide();
      syncFaceHighlightOpacity();
      controls.enabled = true;
      renderer.domElement.style.cursor = '';
      setGizmoStatusText('');
    };

    const onPointerLeave = () => {
      pendingGhostClick = null;
      updateHoveredSibling(null);
      if (!dragState) clearAxisGuide();
      if (hoveredFaceIdRef.current) {
        hoveredFaceIdRef.current = '';
        syncFaceHighlightOpacity();
      }
      if (!dragState) renderer.domElement.style.cursor = '';
    };

    const onDoubleClick = (evt) => {
      if (dragState) return;
      if (showEditGizmoRef.current && toNdc(evt)) {
        const targets = gizmoHitMeshesRef.current;
        if (targets && targets.length > 0) {
          raycaster.setFromCamera(pointerNdc, camera);
          if (raycaster.intersectObjects(targets, false).length > 0) return;
        }
      }
      setDblClickFocusTick((t) => t + 1);
    };

    // Register pointerdown in capture phase so gizmo handle & face drags intercept BEFORE OrbitControls
    renderer.domElement.addEventListener('pointerdown', onPointerDown, true);
    renderer.domElement.addEventListener('pointermove', onPointerMove);
    renderer.domElement.addEventListener('pointerup', endDrag);
    renderer.domElement.addEventListener('pointercancel', endDrag);
    renderer.domElement.addEventListener('pointerleave', onPointerLeave);
    renderer.domElement.addEventListener('dblclick', onDoubleClick);

    const handleResize = () => {
      if (!host) return;
      const { w, h } = measureViewport();
      camera.aspect = w / h;
      camera.updateProjectionMatrix();
      renderer.setSize(w, h, false);
      renderer.domElement.style.height = fillHeightRef.current ? '100%' : `${h}px`;
    };
    resizeCanvasRef.current = handleResize;
    window.addEventListener('resize', handleResize);
    let resizeObs = null;
    if (typeof ResizeObserver !== 'undefined') {
      resizeObs = new ResizeObserver(() => handleResize());
      resizeObs.observe(host);
    }

    const projVec = new THREE.Vector3();
    const syncArtworkCallouts = () => {
      if (!effectiveShowCalloutsRef.current) return;
      const anchors = artAnchorsRef.current;
      if (!anchors || anchors.length === 0) return;
      const wrapEl = wrapRef.current;
      const w = host.clientWidth || wrapEl?.clientWidth || 0;
      const h = host.clientHeight || wrapEl?.clientHeight || 0;
      if (w < 80 || h < 80) return;

      const projectedItems = [];
      let sig = `${w}x${h}`;
      for (const a of anchors) {
        if (!a || !Array.isArray(a.worldPos)) continue;
        projVec.set(a.worldPos[0], a.worldPos[1], a.worldPos[2]);
        projVec.project(camera);
        const visible = projVec.z >= -1 && projVec.z <= 1;
        const sx = (projVec.x * 0.5 + 0.5) * w;
        const sy = (-projVec.y * 0.5 + 0.5) * h;
        const inView = visible && sx >= -24 && sx <= w + 24 && sy >= -24 && sy <= h + 24;
        const pillEl = calloutPillElsRef.current.get(a.id);
        const measuredW = pillEl?.offsetWidth || 0;
        const measuredH = pillEl?.offsetHeight || 0;
        sig += `|${a.id}:${inView ? 1 : 0}:${Math.round(sx * 2)},${Math.round(sy * 2)}:${measuredW}x${measuredH}`;
        projectedItems.push({
          id: a.id,
          title: a.title,
          isPrimary: a.isPrimary,
          canEdit: a.canEdit,
          targetX: sx,
          targetY: sy,
          visible: inView,
          pillWidth: measuredW,
          pillHeight: measuredH
        });
      }

      if (sig === lastCalloutSigRef.current) return;
      lastCalloutSigRef.current = sig;

      const svgEl = calloutSvgRef.current;
      if (svgEl) {
        svgEl.setAttribute('viewBox', `0 0 ${w} ${h}`);
      }

      const reservedRects = [];
      if (wrapEl && typeof wrapEl.getBoundingClientRect === 'function') {
        const wrapRect = wrapEl.getBoundingClientRect();
        wrapEl
          .querySelectorAll(
            '.viewer-corner-stack, .viewer-corner-controls, .viewer-corner-edit-actions, .viewer-ghost-siblings-bar, .sculpture-gizmo-hud-chip, .sculpture-viewer-status-pill'
          )
          .forEach((node) => {
            const r = node.getBoundingClientRect();
            if (r.width > 1 && r.height > 1) {
              reservedRects.push({
                x: r.left - wrapRect.left,
                y: r.top - wrapRect.top,
                w: r.width,
                h: r.height
              });
            }
          });
      }
      const effectiveReserved =
        reservedRects.length > 0
          ? reservedRects
          : buildViewerHudReservedRects({ viewportWidth: w, viewportHeight: h });

      const layouts = computeViewerArtworkCallouts({
        items: projectedItems,
        viewportWidth: w,
        viewportHeight: h,
        reservedRects: effectiveReserved,
        marginPx: 12
      });
      const layoutById = new Map(layouts.map((c) => [c.id, c]));

      for (const a of anchors) {
        const c = layoutById.get(a.id);
        const pillEl = calloutPillElsRef.current.get(a.id);
        const lineGroup = calloutLineElsRef.current.get(a.id);
        if (!c) {
          if (pillEl) pillEl.style.display = 'none';
          if (lineGroup) lineGroup.style.display = 'none';
          continue;
        }
        if (pillEl) {
          pillEl.style.display = 'inline-flex';
          pillEl.dataset.calloutSide = c.side;
          pillEl.style.transform = `translate3d(${c.pillX}px, ${c.pillY}px, 0)`;
        }
        if (lineGroup) {
          lineGroup.style.display = '';
          lineGroup.dataset.calloutSide = c.side;
          const halo = lineGroup.querySelector('.viewer-art-leader-halo');
          const stem = lineGroup.querySelector('.viewer-art-leader-stem');
          const arrow = lineGroup.querySelector('.viewer-art-leader-arrow');
          const dot = lineGroup.querySelector('.viewer-art-leader-dot');
          if (halo) halo.setAttribute('points', c.polylinePoints);
          if (stem) stem.setAttribute('points', c.polylinePoints);
          if (arrow) arrow.setAttribute('points', c.arrowPoints || '');
          if (dot) {
            dot.setAttribute('cx', String(c.targetX));
            dot.setAttribute('cy', String(c.targetY));
          }
        }
      }
    };

    let rafId = 0;
    const loop = () => {
      rafId = requestAnimationFrame(loop);
      controls.update();
      updateThreeWireframeDepthFade(landOverlay, camera.position, {
        camera,
        fadeNearWhenUncontained: true
      });
      updateThreeWireframeDepthFade(gizmoOverlay, camera.position, {
        fadeNearWhenUncontained: false
      });
      const tiltMats = gizmoTiltBarMatsRef.current;
      if (tiltMats?.x && tiltMats?.z) {
        const sel = selectPerpendicularTiltBars(
          camera.position,
          gizmoPivotWorldRef.current,
          gizmoYawRadRef.current
        );
        const xPrimary = sel.primaryAxis === 'x';
        tiltMats.x.opacity = xPrimary ? 0.98 : sel.isXActive ? 0.58 : 0.2;
        tiltMats.x.emissiveIntensity = xPrimary ? 0.72 : sel.isXActive ? 0.36 : 0.12;
        tiltMats.z.opacity = !xPrimary ? 0.98 : sel.isZActive ? 0.58 : 0.2;
        tiltMats.z.emissiveIntensity = !xPrimary ? 0.72 : sel.isZActive ? 0.36 : 0.12;
      }
      renderer.render(scene, camera);
      syncArtworkCallouts();
    };
    loop();

    return () => {
      cancelAnimationFrame(rafId);
      resizeCanvasRef.current = null;
      window.removeEventListener('resize', handleResize);
      resizeObs?.disconnect();
      renderer.domElement.removeEventListener('pointerdown', onPointerDown, true);
      renderer.domElement.removeEventListener('pointermove', onPointerMove);
      renderer.domElement.removeEventListener('pointerup', endDrag);
      renderer.domElement.removeEventListener('pointercancel', endDrag);
      renderer.domElement.removeEventListener('pointerleave', onPointerLeave);
      renderer.domElement.removeEventListener('dblclick', onDoubleClick);
      clearGroup(modelContent);
      clearGroup(landOverlay);
      clearGroup(siblingOverlay);
      clearGroup(siblingGhostGroup);
      siblingGhostEntries.clear();
      siblingHitMeshesRef.current = [];
      clearGroup(gizmoOverlay);
      clearGroup(axisGuideOverlay);
      axisGuideSigRef.current = '';
      gizmoHitMeshesRef.current = [];
      gizmoFaceMeshesRef.current = [];
      gizmoFaceBallVisualsRef.current = [];
      gizmoTiltBarMatsRef.current = { x: null, z: null };
      hoveredFaceIdRef.current = '';
      activeFaceIdRef.current = '';
      isDraggingGizmoRef.current = false;
      clearAutoRotateResumeTimer();
      controls.removeEventListener('start', onControlsStart);
      controls.removeEventListener('end', onControlsEnd);
      autoRotatePausedByUserRef.current = false;
      controls.dispose();
      envRT.dispose();
      pmremGenerator.dispose();
      shadowGround.geometry.dispose();
      shadowGround.material.dispose();
      renderer.domElement.removeEventListener('webglcontextlost', onWebglContextLost, false);
      renderer.domElement.removeEventListener('webglcontextrestored', onWebglContextRestored, false);
      if (gpuBudget.forceContextLossOnUnmount) {
        try {
          renderer.forceContextLoss?.();
        } catch {
          // ignore if context already released
        }
      }
      renderer.dispose();
      if (renderer.domElement.parentNode === host) {
        host.removeChild(renderer.domElement);
      }
      groupRef.current = null;
      modelRotatorRef.current = null;
      modelContentRef.current = null;
      landOverlayRef.current = null;
      siblingOverlayRef.current = null;
      siblingGhostGroupRef.current = null;
      gizmoOverlayRef.current = null;
      axisGuideOverlayRef.current = null;
      if (captureSnapshotPropRef.current) {
        captureSnapshotPropRef.current.current = null;
      }
    };
  }, [webglRetryNonce]);

  useEffect(() => {
    resizeCanvasRef.current?.();
  }, [height, fillHeight]);

  // Load 3D geometry ONCE per model / voxel update at base scale = 1 (zero reload while sliding scale/move)
  const scId = sculpture?.id || '';
  const scFormat = sculpture?.customModel?.format || '';
  const scCid = sculpture?.customModel?.ipfsCid || '';
  const scDownloadUrl = sculpture?.customModel?.downloadUrl || sculpture?.modelGlbUrl || '';
  const scRotY = Number(sculpture?.customModel?.rotationY || 0);

  useEffect(() => {
    const content = modelContentRef.current;
    if (!content) return undefined;
    clearGroup(content);
    framedModeKeyRef.current = '';
    const cachedGhostDims = scId ? siblingGhostEntriesRef.current.get(scId)?.baseSize : null;
    modelBaseSizeRef.current =
      cachedGhostDims || extractSculptureBaseDimensions(sculpture) || { width: 1.4, height: 1.4, depth: 1.4 };

    if (scFormat && sculpture) {
      let cancelled = false;
      setModelStatus('loading');
      setModelErrorMsg('');
      loadCustomModelObject(sculpture, resolveApiUrl, {
        maxAnisotropy: maxAnisotropyRef.current,
        applyCustomScale: false
      })
        .then((loaded) => {
          if (cancelled || !loaded || !modelContentRef.current) {
            if (loaded?.object3d) disposeObject3D(loaded.object3d);
            return;
          }
          enforceCrispTexturesAndShading(loaded.object3d, maxAnisotropyRef.current);
          clearGroup(modelContentRef.current);
          modelContentRef.current.add(loaded.object3d);

          const baseDims = loaded.baseSize || { width: 1.4, height: 1.4, depth: 1.4 };
          modelBaseSizeRef.current = baseDims;
          setModelBoundsVersion((v) => v + 1);
          setModelStatus('ready');
          setModelErrorMsg('');
          onModelBoundsMeasuredRef.current?.(baseDims);
        })
        .catch((err) => {
          if (cancelled) return;
          setModelStatus('error');
          setModelErrorMsg(err?.message || `Unable to load ${scFormat.toUpperCase()} 3D model`);
        });
      return () => {
        cancelled = true;
      };
    }

    setModelStatus('ready');
    setModelErrorMsg('');

    const meshGroup = buildVoxelGroup(voxels);
    const rawBox = new THREE.Box3().setFromObject(meshGroup);
    if (!rawBox.isEmpty()) {
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      rawBox.getSize(size);
      rawBox.getCenter(center);
      // Ground-align voxel geometry cleanly so bottom sits at y = 0 and XZ centered at (0, 0)
      meshGroup.position.set(-center.x, -rawBox.min.y, -center.z);
      const baseDims = {
        width: Math.max(0.08, Math.round(size.x * 10000) / 10000),
        height: Math.max(0.08, Math.round(size.y * 10000) / 10000),
        depth: Math.max(0.08, Math.round(size.z * 10000) / 10000)
      };
      modelBaseSizeRef.current = baseDims;
      setModelBoundsVersion((v) => v + 1);
      onModelBoundsMeasuredRef.current?.(baseDims);
    }
    content.add(meshGroup);
    return undefined;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scId, scFormat, scCid, scDownloadUrl, scRotY, voxels, liveCursor]);

  // Load real 3D translucent ghost meshes ONCE per sibling set (never reloads during slider/gizmo drags)
  const siblingSignaturesKey = (siblingBoxes || [])
    .map((sib) => buildSiblingGeometrySignature(sib))
    .join('||');
  const siblingBoxesForLoadRef = useRef(siblingBoxes);
  siblingBoxesForLoadRef.current = siblingBoxes;

  useEffect(() => {
    const ghostGroup = siblingGhostGroupRef.current;
    if (!ghostGroup) return undefined;
    const entries = siblingGhostEntriesRef.current;

    if (!showLandBounds) {
      ghostGroup.visible = false;
      return undefined;
    }
    ghostGroup.visible = true;

    const currentSibs = Array.isArray(siblingBoxesForLoadRef.current)
      ? siblingBoxesForLoadRef.current
      : [];
    const wantedById = new Map();
    for (const sib of currentSibs) {
      if (!sib?.id) continue;
      wantedById.set(sib.id, { sib, sig: buildSiblingGeometrySignature(sib) });
    }

    // Dispose removed or changed siblings
    for (const [id, entry] of entries.entries()) {
      const wanted = wantedById.get(id);
      if (!wanted || wanted.sig !== entry.signature) {
        entry.disposed = true;
        ghostGroup.remove(entry.pivot);
        disposeObject3D(entry.pivot);
        entries.delete(id);
      }
    }

    let cancelled = false;
    const attachVoxelGhost = (entry, rawVoxels) => {
      if (cancelled || entry.disposed) return;
      if (!Array.isArray(rawVoxels) || rawVoxels.length === 0) return;
      const voxGroup = buildVoxelGroup(rawVoxels);
      const rawBox = new THREE.Box3().setFromObject(voxGroup);
      if (rawBox.isEmpty()) {
        disposeObject3D(voxGroup);
        return;
      }
      const size = new THREE.Vector3();
      const center = new THREE.Vector3();
      rawBox.getSize(size);
      rawBox.getCenter(center);
      voxGroup.position.set(-center.x, -rawBox.min.y, -center.z);
      const ghostMaterials = applyGhostMaterialToObject3D(voxGroup, {
        tintHex: 0x60a5fa,
        opacity: 0.36,
        emissiveIntensity: 0.32
      });
      clearGroup(entry.content);
      entry.content.add(voxGroup);
      entry.ghostMaterials = ghostMaterials;
      entry.baseSize = {
        width: Math.max(0.08, Math.round(size.x * 10000) / 10000),
        height: Math.max(0.08, Math.round(size.y * 10000) / 10000),
        depth: Math.max(0.08, Math.round(size.z * 10000) / 10000)
      };
      entry.hasRealMesh = true;
      setGhostMeshVersion((v) => v + 1);
    };

    for (const [id, { sib, sig }] of wantedById.entries()) {
      if (entries.has(id)) continue;
      const sibSc = sib.sculpture || null;
      const pivot = new THREE.Group();
      const rotator = new THREE.Group();
      rotator.rotation.order = 'YXZ';
      const content = new THREE.Group();
      rotator.add(content);
      pivot.add(rotator);
      pivot.visible = false;
      ghostGroup.add(pivot);

      const entry = {
        id,
        signature: sig,
        pivot,
        rotator,
        content,
        ghostMaterials: [],
        baseSize: extractSculptureBaseDimensions(sibSc),
        hasRealMesh: false,
        disposed: false
      };
      entries.set(id, entry);

      const sibFormat = sibSc?.customModel?.format || '';
      if (sibFormat && sibSc) {
        loadCustomModelObject(sibSc, resolveApiUrl, {
          maxAnisotropy: Math.min(4, maxAnisotropyRef.current),
          applyCustomScale: false
        })
          .then((loaded) => {
            if (cancelled || entry.disposed || !loaded?.object3d) {
              if (loaded?.object3d) disposeObject3D(loaded.object3d);
              return;
            }
            const ghostMaterials = applyGhostMaterialToObject3D(loaded.object3d, {
              tintHex: 0x60a5fa,
              opacity: 0.36,
              emissiveIntensity: 0.32
            });
            clearGroup(entry.content);
            entry.content.add(loaded.object3d);
            entry.ghostMaterials = ghostMaterials;
            entry.baseSize = loaded.baseSize || entry.baseSize;
            entry.hasRealMesh = true;
            setGhostMeshVersion((v) => v + 1);
          })
          .catch(() => {
            // Keep translucent ghost bounding volume fallback
          });
      } else if (Array.isArray(sibSc?.voxels) && sibSc.voxels.length > 0) {
        attachVoxelGhost(entry, sibSc.voxels);
      } else if (sibSc?.id && Number(sibSc.voxelCount || 0) > 0) {
        api
          .getSculpture(sibSc.id)
          .then((res) => {
            if (cancelled || entry.disposed) return;
            if (Array.isArray(res?.sculpture?.voxels) && res.sculpture.voxels.length > 0) {
              attachVoxelGhost(entry, res.sculpture.voxels);
            }
          })
          .catch(() => {});
      }
    }

    return () => {
      cancelled = true;
    };
  }, [siblingSignaturesKey, showLandBounds]);

  // Clear hover badge if hovered sibling disappears or becomes the active edited sculpture
  useEffect(() => {
    if (!hoveredSibling?.id) return;
    if (!showLandBounds || !(siblingBoxes || []).some((s) => s.id === hoveredSibling.id)) {
      setHoveredSibling(null);
    }
  }, [hoveredSibling?.id, showLandBounds, siblingBoxes]);

  // Fast 60fps transform, land-bounds wireframe, sibling ghost transforms & 3D artwork gizmo bars/points
  useEffect(() => {
    const pivot = groupRef.current;
    const rotator = modelRotatorRef.current;
    const content = modelContentRef.current;
    const landOverlay = landOverlayRef.current;
    const siblingOverlay = siblingOverlayRef.current;
    const gizmoOverlay = gizmoOverlayRef.current;
    if (!pivot || !rotator || !content || !landOverlay || !siblingOverlay || !gizmoOverlay) return;

    const effScale = Math.max(
      0.001,
      Number(liveTransform?.scale ?? extractSculptureScale(sculpture) ?? 1)
    );
    const savedRot = extractSculptureRotation(sculpture);
    const yawDeg = liveTransform?.yaw !== undefined ? Number(liveTransform.yaw) : savedRot.yaw;
    const pitchDeg =
      liveTransform?.pitch !== undefined ? Number(liveTransform.pitch) : savedRot.pitch;
    const rollDeg = liveTransform?.roll !== undefined ? Number(liveTransform.roll) : savedRot.roll;
    const yawRad = yawToRadians(yawDeg);
    const pitchRad = tiltToRadians(pitchDeg);
    const rollRad = tiltToRadians(rollDeg);

    const baseDims = modelBaseSizeRef.current || { width: 1.4, height: 1.4, depth: 1.4 };
    const unscaledYawLocal = computeRotatedBoxDimensions({
      width: baseDims.width,
      height: baseDims.height,
      depth: baseDims.depth,
      yaw: 0,
      pitch: pitchDeg,
      roll: rollDeg,
      scale: 1
    });

    // Rotate around the sculpture's 3D centroid and seat its rotated bottom flush on y = dy
    content.position.set(0, -baseDims.height / 2, 0);
    rotator.rotation.order = 'YXZ';
    rotator.rotation.set(pitchRad, yawRad, rollRad);
    rotator.position.set(0, unscaledYawLocal.effH / 2, 0);

    pivot.scale.setScalar(effScale);
    pivot.rotation.set(0, 0, 0);

    clearGroup(landOverlay);
    clearGroup(siblingOverlay);
    clearGroup(gizmoOverlay);
    if (!showEditGizmo && axisGuideOverlayRef.current) {
      clearGroup(axisGuideOverlayRef.current);
      axisGuideSigRef.current = '';
      setAxisGuideState((prev) => (prev.faceId || prev.mode ? { faceId: '', mode: '' } : prev));
    }
    gizmoHitMeshesRef.current = [];
    gizmoFaceMeshesRef.current = [];
    gizmoFaceBallVisualsRef.current = [];
    gizmoTiltBarMatsRef.current = { x: null, z: null };
    siblingHitMeshesRef.current = [];
    gizmoYawRadRef.current = yawRad;

    const hasLand =
      showLandBounds &&
      parcelVolume &&
      Number(parcelVolume.widthMeters) > 0 &&
      Number(parcelVolume.depthMeters) > 0 &&
      Number(parcelVolume.heightMeters) > 0;
    if (siblingGhostGroupRef.current) {
      siblingGhostGroupRef.current.visible = Boolean(hasLand);
    }

    const desiredAutoRotate = hasLand || showEditGizmo ? false : Boolean(autoRotate);
    autoRotateDesiredRef.current = desiredAutoRotate;
    if (controlsRef.current) {
      controlsRef.current.autoRotate =
        desiredAutoRotate && !autoRotatePausedByUserRef.current;
      controlsRef.current.autoRotateSpeed =
        Number(autoRotateSpeed) > 0 ? Number(autoRotateSpeed) : 1.4;
    }

    const baseX = hasLand ? Number(liveTransform?.baseX || 0) : 0;
    const baseZ = hasLand ? Number(liveTransform?.baseZ || 0) : 0;
    const dx = hasLand ? Number(liveTransform?.dx || 0) : 0;
    const dy = hasLand ? Math.max(0, Number(liveTransform?.dy || 0)) : 0;
    const dz = hasLand ? Number(liveTransform?.dz || 0) : 0;

    pivot.position.set(baseX + dx, dy, baseZ + dz);

    const footW = Math.max(0.32, unscaledYawLocal.effW * effScale);
    const footH = Math.max(0.32, unscaledYawLocal.effH * effScale);
    const footD = Math.max(0.32, unscaledYawLocal.effD * effScale);

    // 0) Interactive 3D Bars & Drag Points (matching Land Builder handles) directly around the artwork!
    if (showEditGizmo) {
      const gizmoRoot = new THREE.Group();
      gizmoRoot.position.set(baseX + dx, dy, baseZ + dz);
      gizmoRoot.rotation.y = yawRad;
      gizmoPivotWorldRef.current = [baseX + dx, dy, baseZ + dz];
      gizmoFootSizeRef.current = [footW, footH, footD];

      const hw = footW / 2;
      const hd = footD / 2;
      const maxSpan = Math.max(footW, footH, footD, 0.25);
      const gizmoSizing = computeBoxGizmoSizing({ footW, footH, footD });
      const knobR = gizmoSizing.cornerRadius;
      const barR = gizmoSizing.barRadius;
      const hitPad = gizmoSizing.hitRadius;
      gizmoHandleFrontTolRef.current = Math.min(0.28, Math.max(0.05, hitPad * 0.75));

      const frameColor = placementBlocked ? 0xff4d6d : 0x00f5d4;
      const frameLine = createDepthFadedThreeBoxWireframe(footW, footH, footD, frameColor, {
        nearOpacity: 0.96,
        farOpacity: 0.42
      });
      gizmoRoot.add(frameLine);

      const hitList = [];
      const invisibleHitMat = new THREE.MeshBasicMaterial({ visible: false });

      // (A) 4 Glowing Corner Scale Points (gold spheres = 15% of rectangle side + crisp scale collar ring)
      const scaleMat = new THREE.MeshStandardMaterial({
        color: placementBlocked ? 0xff4d6d : 0xffd166,
        emissive: placementBlocked ? 0xff4d6d : 0xffb703,
        emissiveIntensity: 0.65,
        roughness: 0.25,
        metalness: 0.2
      });
      const scaleRingMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.82
      });
      const cornerCoords = [
        [-hw, hd],
        [hw, hd],
        [hw, -hd],
        [-hw, -hd]
      ];
      for (const [cx, cz] of cornerCoords) {
        const dot = new THREE.Mesh(new THREE.SphereGeometry(knobR, 16, 14), scaleMat);
        dot.position.set(cx, knobR * 0.65, cz);
        dot.userData = { gizmoRole: 'scale-ball-visual', radius: knobR };
        gizmoRoot.add(dot);

        // Crisp horizontal scale collar ring around each corner ball so Scale (⤢) is clearly distinct from Move
        const scaleRing = new THREE.Mesh(
          new THREE.TorusGeometry(knobR * 1.28, Math.max(0.0025, knobR * 0.14), 8, 20),
          scaleRingMat
        );
        scaleRing.rotation.x = Math.PI / 2;
        scaleRing.position.copy(dot.position);
        gizmoRoot.add(scaleRing);

        const hit = new THREE.Mesh(new THREE.SphereGeometry(hitPad, 10, 8), invisibleHitMat);
        hit.position.copy(dot.position);
        hit.userData = { gizmoRole: 'scale' };
        gizmoRoot.add(hit);
        hitList.push(hit);
      }

      // (B) 4 Horizontal Edge Tilt Bars — bars perpendicular to the user's view highlight & tilt the model up/down from that direction
      const tiltMatX = new THREE.MeshStandardMaterial({
        color: 0x00f5d4,
        emissive: 0x00c9b1,
        emissiveIntensity: 0.65,
        roughness: 0.28,
        metalness: 0.2,
        transparent: true,
        opacity: 0.95
      });
      const tiltMatZ = new THREE.MeshStandardMaterial({
        color: 0x00f5d4,
        emissive: 0x00c9b1,
        emissiveIntensity: 0.65,
        roughness: 0.28,
        metalness: 0.2,
        transparent: true,
        opacity: 0.95
      });
      gizmoTiltBarMatsRef.current = { x: tiltMatX, z: tiltMatZ };

      const sideEdgeDefs = [
        { localAxis: 'x', x: 0, z: hd, len: Math.max(0.1, footW * 0.56), rotZ: Math.PI / 2, rotX: 0 },
        { localAxis: 'x', x: 0, z: -hd, len: Math.max(0.1, footW * 0.56), rotZ: Math.PI / 2, rotX: 0 },
        { localAxis: 'z', x: hw, z: 0, len: Math.max(0.1, footD * 0.56), rotZ: 0, rotX: Math.PI / 2 },
        { localAxis: 'z', x: -hw, z: 0, len: Math.max(0.1, footD * 0.56), rotZ: 0, rotX: Math.PI / 2 }
      ];
      for (const edge of sideEdgeDefs) {
        const bar = new THREE.Mesh(
          new THREE.CylinderGeometry(barR, barR, edge.len, 10),
          edge.localAxis === 'z' ? tiltMatZ : tiltMatX
        );
        bar.position.set(edge.x, knobR * 0.6, edge.z);
        bar.rotation.set(edge.rotX, 0, edge.rotZ);
        gizmoRoot.add(bar);

        const hitBar = new THREE.Mesh(
          new THREE.CylinderGeometry(hitPad * 0.72, hitPad * 0.72, edge.len + 0.06, 8),
          invisibleHitMat
        );
        hitBar.position.copy(bar.position);
        hitBar.rotation.copy(bar.rotation);
        hitBar.userData = {
          gizmoRole: 'tilt',
          tiltLocalAxis: edge.localAxis
        };
        gizmoRoot.add(hitBar);
        hitList.push(hitBar);
      }

      // (C) 4 Vertical Corner Rotation Bars (sky-blue vertical bars along corners for Yaw rotation)
      const rotMat = new THREE.MeshStandardMaterial({
        color: 0x38bdf8,
        emissive: 0x0284c7,
        emissiveIntensity: 0.5,
        roughness: 0.3,
        metalness: 0.2
      });
      const vertBarH = Math.max(0.12, footH * 0.68);
      for (const [cx, cz] of cornerCoords) {
        const vBar = new THREE.Mesh(
          new THREE.CylinderGeometry(barR * 0.9, barR * 0.9, vertBarH, 10),
          rotMat
        );
        vBar.position.set(cx, footH * 0.52, cz);
        gizmoRoot.add(vBar);

        const hitV = new THREE.Mesh(
          new THREE.CylinderGeometry(hitPad * 0.68, hitPad * 0.68, vertBarH + 0.05, 8),
          invisibleHitMat
        );
        hitV.position.copy(vBar.position);
        hitV.userData = { gizmoRole: 'rotate' };
        gizmoRoot.add(hitV);
        hitList.push(hitV);
      }

      // (D) 5 Red Face Move Balls (diameter = 15% of each face's shorter side + outward directional arrow cue)
      const faceBallMat = new THREE.MeshStandardMaterial({
        color: 0xff3b5c,
        emissive: 0xd91c47,
        emissiveIntensity: 0.68,
        roughness: 0.22,
        metalness: 0.18
      });
      const faceCueMat = new THREE.MeshBasicMaterial({
        color: 0xffffff,
        transparent: true,
        opacity: 0.9
      });
      const faceBallSpecs = {
        top: { center: [0, footH, 0], normal: [0, 1, 0] },
        front: { center: [0, footH / 2, hd], normal: [0, 0, 1] },
        back: { center: [0, footH / 2, -hd], normal: [0, 0, -1] },
        right: { center: [hw, footH / 2, 0], normal: [1, 0, 0] },
        left: { center: [-hw, footH / 2, 0], normal: [-1, 0, 0] }
      };
      const upVec = new THREE.Vector3(0, 1, 0);
      const faceBallVisualList = [];
      for (const face of GIZMO_FACE_BALL_FACES) {
        const spec = faceBallSpecs[face.id];
        if (!spec) continue;
        const faceR = gizmoSizing.faceBallRadii[face.id] ?? knobR;
        const isActiveBall = activeFaceIdRef.current === face.id;
        const isHoverBall = hoveredFaceIdRef.current === face.id;
        const initBallScale = isActiveBall ? 1.24 : isHoverBall ? 1.15 : 1;
        const faceBall = new THREE.Mesh(new THREE.SphereGeometry(faceR, 16, 14), faceBallMat);
        faceBall.position.set(spec.center[0], spec.center[1], spec.center[2]);
        faceBall.scale.setScalar(initBallScale);
        faceBall.userData = { gizmoRole: 'face-ball-visual', gizmoFaceId: face.id, radius: faceR };
        gizmoRoot.add(faceBall);

        // Outward directional arrow cone tip on the face ball so users immediately recognize it pulls/pushes along that axis
        const normalVec = new THREE.Vector3(spec.normal[0], spec.normal[1], spec.normal[2]).normalize();
        const arrowCone = new THREE.Mesh(
          new THREE.ConeGeometry(faceR * 0.58, faceR * 0.95, 10),
          faceCueMat
        );
        arrowCone.quaternion.setFromUnitVectors(upVec, normalVec);
        arrowCone.position
          .copy(faceBall.position)
          .addScaledVector(normalVec, faceR * 1.28);
        arrowCone.scale.setScalar(initBallScale);
        gizmoRoot.add(arrowCone);
        faceBallVisualList.push({ faceId: face.id, ball: faceBall, cone: arrowCone });

        const hitBall = new THREE.Mesh(
          new THREE.SphereGeometry(Math.max(hitPad, faceR * 2.4), 10, 8),
          invisibleHitMat
        );
        hitBall.position
          .copy(faceBall.position)
          .addScaledVector(normalVec, faceR * 0.45);
        hitBall.userData = {
          gizmoRole: 'face-axis',
          gizmoFace: face,
          gizmoFaceBall: true
        };
        gizmoRoot.add(hitBall);
        hitList.push(hitBall);
      }
      gizmoFaceBallVisualsRef.current = faceBallVisualList;

      // (E) Vertical Height Measurement Ruler alongside the rotated artwork (0 -> rotated top)
      const rulerOffset = Math.max(0.14, knobR * 1.4);
      const rulerX = hw + rulerOffset;
      const rulerZ = hd + rulerOffset * 0.4;
      const rulerPts = [
        new THREE.Vector3(rulerX, 0, rulerZ),
        new THREE.Vector3(rulerX, footH, rulerZ)
      ];
      const tickLen = Math.max(0.08, Math.min(0.28, maxSpan * 0.08));
      const tickSteps = 4;
      for (let t = 0; t <= tickSteps; t += 1) {
        const ty = (footH * t) / tickSteps;
        const len = t === 0 || t === tickSteps ? tickLen * 1.35 : tickLen * 0.7;
        rulerPts.push(
          new THREE.Vector3(rulerX - len, ty, rulerZ),
          new THREE.Vector3(rulerX + len * 0.45, ty, rulerZ)
        );
      }
      const rulerGeo = new THREE.BufferGeometry().setFromPoints(rulerPts);
      const rulerLines = new THREE.LineSegments(
        rulerGeo,
        new THREE.LineBasicMaterial({
          color: 0xffd166,
          transparent: true,
          opacity: 0.92
        })
      );
      gizmoRoot.add(rulerLines);

      // (F) 6 Interactive Draggable Box Faces / Planes (drag directly on any face to move the model)
      const faceList = [];
      const facePad = 0.003;
      const faceGeometries = {
        top: {
          w: footW,
          h: footD,
          pos: [0, footH + facePad, 0],
          rot: [-Math.PI / 2, 0, 0]
        },
        bottom: {
          w: footW,
          h: footD,
          pos: [0, 0.004, 0],
          rot: [Math.PI / 2, 0, 0]
        },
        front: {
          w: footW,
          h: footH,
          pos: [0, footH / 2, hd + facePad],
          rot: [0, 0, 0]
        },
        back: {
          w: footW,
          h: footH,
          pos: [0, footH / 2, -hd - facePad],
          rot: [0, Math.PI, 0]
        },
        right: {
          w: footD,
          h: footH,
          pos: [hw + facePad, footH / 2, 0],
          rot: [0, Math.PI / 2, 0]
        },
        left: {
          w: footD,
          h: footH,
          pos: [-hw - facePad, footH / 2, 0],
          rot: [0, -Math.PI / 2, 0]
        }
      };
      for (const face of GIZMO_BOX_FACES) {
        const spec = faceGeometries[face.id];
        if (!spec) continue;
        const isActiveFace = activeFaceIdRef.current === face.id;
        const isHoverFace = hoveredFaceIdRef.current === face.id;
        const faceMat = new THREE.MeshBasicMaterial({
          color: frameColor,
          transparent: true,
          opacity: isActiveFace ? 0.24 : isHoverFace ? 0.14 : 0,
          depthWrite: false,
          side: THREE.FrontSide
        });
        const faceMesh = new THREE.Mesh(new THREE.PlaneGeometry(spec.w, spec.h), faceMat);
        faceMesh.position.set(spec.pos[0], spec.pos[1], spec.pos[2]);
        faceMesh.rotation.set(spec.rot[0], spec.rot[1], spec.rot[2]);
        faceMesh.renderOrder = 3;
        faceMesh.userData = { gizmoRole: 'face', gizmoFace: face };
        gizmoRoot.add(faceMesh);
        faceList.push(faceMesh);
      }

      gizmoOverlay.add(gizmoRoot);
      gizmoHitMeshesRef.current = hitList;
      gizmoFaceMeshesRef.current = faceList;
    }

    if (!hasLand) {
      pivot.updateMatrixWorld(true);
      const worldBox = new THREE.Box3().setFromObject(pivot);
      let boxW = footW;
      let boxH = footH;
      let rawBoxH = footH;
      let boxD = footD;
      let boxCx = 0;
      let boxCz = 0;
      let boxMinY = 0;
      if (!worldBox.isEmpty()) {
        const wSize = new THREE.Vector3();
        const wCenter = new THREE.Vector3();
        worldBox.getSize(wSize);
        worldBox.getCenter(wCenter);
        boxW = Math.max(0.08, wSize.x);
        boxH = Math.max(0.08, wSize.y);
        rawBoxH = Math.max(0.01, wSize.y);
        boxD = Math.max(0.08, wSize.z);
        boxCx = wCenter.x;
        boxCz = wCenter.z;
        boxMinY = worldBox.min.y;
      }

      artAnchorsRef.current = sculpture?.title
        ? [
            {
              id: scId || 'primary',
              title: sculpture.title,
              isPrimary: true,
              canEdit: false,
              worldPos: [boxCx, boxMinY + rawBoxH * 0.72, boxCz]
            }
          ]
        : [];
      lastCalloutSigRef.current = '';

      const targetFov = isometricFocus ? ISOMETRIC_PREVIEW_FOV_DEG : 42;
      const measuredH = fillHeight
        ? Math.max(220, hostRef.current?.clientHeight || (typeof height === 'number' ? height : 320))
        : Math.max(160, typeof height === 'number' ? height : 300);
      const camAspect =
        cameraRef.current?.aspect ||
        Math.max(0.8, (hostRef.current?.clientWidth || 560) / measuredH);
      const safeFitMargin =
        Number.isFinite(Number(fitMarginFraction)) && Number(fitMarginFraction) > 0
          ? Number(fitMarginFraction)
          : 0;
      const framing = computeIsometricModelFraming({
        width: boxW,
        height: boxH,
        depth: boxD,
        centerX: boxCx,
        centerY: boxMinY + boxH * (safeFitMargin > 0 ? 0.5 : 0.48),
        centerZ: boxCz,
        minY: boxMinY,
        fovDeg: targetFov,
        aspect: camAspect,
        fillRatio: isometricFocus ? 0.76 : 0.74,
        fitMarginFraction: safeFitMargin
      });

      if (gridRef.current) {
        gridRef.current.visible = !cleanShowcase;
        gridRef.current.position.set(boxCx, framing.groundY, boxCz);
        gridRef.current.scale.setScalar(framing.gridScale);
      }
      if (shadowGroundRef.current) {
        shadowGroundRef.current.position.set(boxCx, framing.groundY + 0.002, boxCz);
        shadowGroundRef.current.scale.setScalar(framing.shadowScale);
      }
      if (keyLightRef.current) {
        const span = framing.lightSpan;
        keyLightRef.current.position.set(
          boxCx + span * 0.72,
          framing.target[1] + span * 1.15,
          boxCz + span * 0.82
        );
        keyLightRef.current.target.position.set(framing.target[0], framing.target[1], framing.target[2]);
        keyLightRef.current.shadow.camera.left = -span;
        keyLightRef.current.shadow.camera.right = span;
        keyLightRef.current.shadow.camera.top = span;
        keyLightRef.current.shadow.camera.bottom = -span;
        keyLightRef.current.shadow.camera.updateProjectionMatrix();
      }

      const soloKey = `${isometricFocus ? 'iso' : 'solo'}:${scId}:${safeFitMargin}:${cleanShowcase ? 1 : 0}:${modelBoundsVersion}:${resetViewTick}:${dblClickFocusTick}`;
      if (!liveCursor && framedModeKeyRef.current !== soloKey && controlsRef.current && cameraRef.current) {
        framedModeKeyRef.current = soloKey;
        const cam = cameraRef.current;
        if (Math.abs(cam.fov - framing.fov) > 0.05 || Math.abs(cam.near - framing.near) > 0.005) {
          cam.fov = framing.fov;
          cam.near = framing.near;
          cam.far = framing.far;
          cam.updateProjectionMatrix();
        }
        controlsRef.current.minDistance = framing.minDistance;
        controlsRef.current.maxDistance = framing.maxDistance;
        controlsRef.current.target.set(framing.target[0], framing.target[1], framing.target[2]);
        cam.position.set(framing.position[0], framing.position[1], framing.position[2]);
        controlsRef.current.update();
      }
      return;
    }

    const volW = Number(parcelVolume.widthMeters);
    const volD = Number(parcelVolume.depthMeters);
    const volH = Number(parcelVolume.heightMeters);

    // 1) Land Bounds 3D Wireframe Box + Translucent Floor Plane
    const wireColor = placementBlocked
      ? 0xff4d6d
      : siblingBoxes.some((s) => s.wasPushed)
      ? 0xffd166
      : 0xff1f8f;

    const wireLine = createDepthFadedThreeBoxWireframe(volW, volH, volD, wireColor, {
      nearOpacity: 0.96,
      farOpacity: 0.4
    });
    landOverlay.add(wireLine);
    if (cameraRef.current) {
      updateThreeWireframeDepthFade(landOverlay, cameraRef.current.position, {
        camera: cameraRef.current,
        fadeNearWhenUncontained: true
      });
      updateThreeWireframeDepthFade(gizmoOverlay, cameraRef.current.position, {
        fadeNearWhenUncontained: false
      });
    }

    const floorMesh = new THREE.Mesh(
      new THREE.PlaneGeometry(volW, volD),
      new THREE.MeshBasicMaterial({
        color: wireColor,
        transparent: true,
        opacity: 0.08,
        side: THREE.DoubleSide,
        depthWrite: false
      })
    );
    floorMesh.rotation.x = -Math.PI / 2;
    floorMesh.position.y = -0.004;
    floorMesh.renderOrder = -1;
    landOverlay.add(floorMesh);

    // Target footprint ring directly under the active sculpture (skip duplicate when gizmo frame is visible)
    if (!showEditGizmo) {
      const targetFootGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(footW, 0.04, footD));
      const targetFootLine = new THREE.LineSegments(
        targetFootGeo,
        new THREE.LineBasicMaterial({
          color: placementBlocked ? 0xff4d6d : 0xffd166,
          transparent: true,
          opacity: 0.95
        })
      );
      targetFootLine.position.set(baseX + dx, Math.max(0.02, dy + 0.02), baseZ + dz);
      targetFootLine.rotation.y = yawRad;
      landOverlay.add(targetFootLine);
    }

    // 2) Sibling Artworks on the Same Land — Real 3D Ghost Meshes + Click-to-Edit Hit Volumes
    const ghostHitList = [];
    const ghostHitMat = new THREE.MeshBasicMaterial({ visible: false });
    const hoveredSibId = hoveredSibling?.id || '';
    const ghostEntries = siblingGhostEntriesRef.current;
    const activeSiblingIds = new Set();

    for (const sib of siblingBoxes || []) {
      const b = sib?.box;
      if (!b) continue;
      activeSiblingIds.add(sib.id);
      const sw = Math.max(0.18, Number(b.effW || 0.5));
      const sh = Math.max(0.18, Number(b.effH || 0.5));
      const sd = Math.max(0.18, Number(b.effD || 0.5));
      const isHovered = hoveredSibId === sib.id;
      const canEditSib = Boolean(sib.canEdit);
      const sibColor = sib.isColliding
        ? 0xff4d6d
        : sib.wasPushed
        ? 0xffd166
        : isHovered && canEditSib
        ? 0x00f5d4
        : canEditSib
        ? 0x60a5fa
        : 0x94a3b8;
      const ghostOpacity = sib.isColliding
        ? 0.56
        : isHovered
        ? canEditSib
          ? 0.62
          : 0.44
        : sib.wasPushed
        ? 0.48
        : canEditSib
        ? 0.36
        : 0.24;

      const entry = ghostEntries.get(sib.id);
      if (entry && entry.hasRealMesh) {
        const sibSc = sib.sculpture || null;
        const sibRot = extractSculptureRotation(sibSc);
        const sibScale = Math.max(
          0.001,
          Number(sib.scale ?? extractSculptureScale(sibSc) ?? 1)
        );
        const sibYawDeg = sib.yaw !== undefined ? Number(sib.yaw) : sibRot.yaw;
        const sibPitchDeg = sib.pitch !== undefined ? Number(sib.pitch) : sibRot.pitch;
        const sibRollDeg = sib.roll !== undefined ? Number(sib.roll) : sibRot.roll;
        const sibBase = entry.baseSize || { width: 1, height: 1, depth: 1 };
        const sibUnscaledRot = computeRotatedBoxDimensions({
          width: sibBase.width,
          height: sibBase.height,
          depth: sibBase.depth,
          yaw: 0,
          pitch: sibPitchDeg,
          roll: sibRollDeg,
          scale: 1
        });
        entry.content.position.set(0, -sibBase.height / 2, 0);
        entry.rotator.rotation.order = 'YXZ';
        entry.rotator.rotation.set(
          tiltToRadians(sibPitchDeg),
          yawToRadians(sibYawDeg),
          tiltToRadians(sibRollDeg)
        );
        entry.rotator.position.set(0, sibUnscaledRot.effH / 2, 0);
        entry.pivot.scale.setScalar(sibScale);
        entry.pivot.position.set(b.cx, Math.max(0, Number(b.minY ?? 0)), b.cz);
        entry.pivot.visible = true;

        updateGhostMaterialsStyle(entry.ghostMaterials, {
          tintHex: sibColor,
          opacity: ghostOpacity,
          emissiveIntensity: isHovered ? 0.58 : sib.wasPushed || sib.isColliding ? 0.45 : 0.28
        });

        // Subtle footprint outline (or full wireframe highlight on hover / push / collision)
        if (isHovered || sib.wasPushed || sib.isColliding) {
          const highlightGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sw, sh, sd));
          const highlightWire = new THREE.LineSegments(
            highlightGeo,
            new THREE.LineBasicMaterial({
              color: sibColor,
              transparent: true,
              opacity: isHovered ? 0.96 : 0.85
            })
          );
          highlightWire.position.set(b.cx, b.cy, b.cz);
          siblingOverlay.add(highlightWire);
        } else {
          const footGeo = new THREE.EdgesGeometry(new THREE.BoxGeometry(sw, 0.03, sd));
          const footWire = new THREE.LineSegments(
            footGeo,
            new THREE.LineBasicMaterial({
              color: sibColor,
              transparent: true,
              opacity: canEditSib ? 0.55 : 0.3
            })
          );
          footWire.position.set(b.cx, Math.max(0.015, Number(b.minY ?? 0) + 0.015), b.cz);
          siblingOverlay.add(footWire);
        }
      } else {
        if (entry) entry.pivot.visible = false;
        const sGeo = new THREE.BoxGeometry(sw, sh, sd);
        const sMesh = new THREE.Mesh(
          sGeo,
          new THREE.MeshStandardMaterial({
            color: sibColor,
            transparent: true,
            opacity: isHovered ? 0.42 : sib.wasPushed || sib.isColliding ? 0.34 : 0.2,
            depthWrite: false,
            roughness: 0.4,
            metalness: 0.1
          })
        );
        sMesh.position.set(b.cx, b.cy, b.cz);
        siblingOverlay.add(sMesh);

        const sEdges = new THREE.EdgesGeometry(sGeo);
        const sWire = new THREE.LineSegments(
          sEdges,
          new THREE.LineBasicMaterial({
            color: sibColor,
            transparent: true,
            opacity: isHovered ? 1 : 0.78
          })
        );
        sWire.position.set(b.cx, b.cy, b.cz);
        siblingOverlay.add(sWire);
      }

      // Raycast hit volume for click-to-edit on ghost objects
      const hitMesh = new THREE.Mesh(
        new THREE.BoxGeometry(sw * 1.06, sh * 1.06, sd * 1.06),
        ghostHitMat
      );
      hitMesh.position.set(b.cx, b.cy, b.cz);
      hitMesh.userData = {
        siblingId: sib.id,
        siblingTitle: sib.title || 'Artwork',
        canEdit: canEditSib
      };
      siblingOverlay.add(hitMesh);
      ghostHitList.push(hitMesh);
    }

    for (const [id, entry] of ghostEntries.entries()) {
      if (!activeSiblingIds.has(id)) {
        entry.pivot.visible = false;
      }
    }
    siblingHitMeshesRef.current = ghostHitList;

    // Scale grid & shadow plane to land volume
    const maxHoriz = Math.max(volW, volD, 6);
    if (gridRef.current) {
      gridRef.current.position.set(0, -0.02, 0);
      gridRef.current.scale.setScalar(Math.max(1, maxHoriz / 6));
    }
    if (shadowGroundRef.current) {
      shadowGroundRef.current.position.set(0, -0.015, 0);
      shadowGroundRef.current.scale.setScalar(Math.max(1, maxHoriz / 8));
    }
    if (keyLightRef.current) {
      const span = Math.max(8, Math.max(volW, volD, volH) * 0.9);
      keyLightRef.current.position.set(span * 0.7, Math.max(10, volH * 1.25), span * 0.8);
      keyLightRef.current.target.position.set(0, volH * 0.3, 0);
      keyLightRef.current.shadow.camera.left = -span;
      keyLightRef.current.shadow.camera.right = span;
      keyLightRef.current.shadow.camera.top = span;
      keyLightRef.current.shadow.camera.bottom = -span;
      keyLightRef.current.shadow.camera.updateProjectionMatrix();
    }

    // Compute live model world center inside the land for inside-land focus & smooth follow
    pivot.updateMatrixWorld(true);
    const liveWorldBox = new THREE.Box3().setFromObject(pivot);
    let modelW = footW;
    let modelH = footH;
    let rawModelH = footH;
    let modelD = footD;
    let modelCx = baseX + dx;
    let modelCy = dy + footH * 0.48;
    let modelCz = baseZ + dz;
    let modelMinY = dy;
    if (!liveWorldBox.isEmpty()) {
      const mSize = new THREE.Vector3();
      const mCenter = new THREE.Vector3();
      liveWorldBox.getSize(mSize);
      liveWorldBox.getCenter(mCenter);
      modelW = Math.max(0.18, mSize.x);
      modelH = Math.max(0.18, mSize.y);
      rawModelH = Math.max(0.01, mSize.y);
      modelD = Math.max(0.18, mSize.z);
      modelCx = mCenter.x;
      modelCy = liveWorldBox.min.y + modelH * 0.48;
      modelCz = mCenter.z;
      modelMinY = liveWorldBox.min.y;
    }

    // Store live 3D world anchor points for the leader-line-with-label art callouts
    const nextAnchors = [];
    if (sculpture?.title) {
      nextAnchors.push({
        id: scId || 'primary',
        title: sculpture.title,
        isPrimary: true,
        canEdit: false,
        worldPos: [modelCx, modelMinY + rawModelH * 0.72, modelCz]
      });
    }
    if (showLandBounds && Array.isArray(siblingBoxes) && siblingBoxes.length > 0) {
      for (const sib of siblingBoxes) {
        if (!sib?.id || !sib?.box) continue;
        const b = sib.box;
        const sh = Math.max(0.15, Number(b.sizeY || 0.5));
        const anchorY = Number.isFinite(Number(b.maxY))
          ? Math.max(0.06, Number(b.maxY) * 0.9)
          : Math.max(0.06, Number(b.cy || 0) + sh * 0.42);
        nextAnchors.push({
          id: sib.id,
          title: sib.title || 'Artwork',
          isPrimary: false,
          canEdit: Boolean(sib.canEdit && onSelectSiblingRef.current),
          worldPos: [Number(b.cx || 0), anchorY, Number(b.cz || 0)]
        });
      }
    }
    artAnchorsRef.current = nextAnchors;
    lastCalloutSigRef.current = '';

    const effectiveFocus = cameraFocus === 'land' ? 'land' : 'model';
    const areaKey =
      targetViewportAreaFraction !== null &&
      targetViewportAreaFraction !== undefined &&
      Number.isFinite(Number(targetViewportAreaFraction)) &&
      Number(targetViewportAreaFraction) > 0
        ? Number(targetViewportAreaFraction).toFixed(3)
        : 'default';
    const landKey = `${effectiveFocus}:${scId}:${modelBoundsVersion}:${volW.toFixed(1)}x${volD.toFixed(1)}x${volH.toFixed(1)}:${areaKey}:${resetViewTick}:${dblClickFocusTick}`;
    if (
      !isDraggingGizmoRef.current &&
      framedModeKeyRef.current !== landKey &&
      controlsRef.current &&
      cameraRef.current
    ) {
      framedModeKeyRef.current = landKey;
      const cam = cameraRef.current;
      const framing =
        effectiveFocus === 'land'
          ? computeIsometricLandFraming({
              volW,
              volH,
              volD,
              modelHeight: modelH,
              fovDeg: 46,
              aspect: cam.aspect || 1.5
            })
          : computeInsideLandModelFraming({
              modelWidth: modelW,
              modelHeight: modelH,
              modelDepth: modelD,
              modelCenterX: modelCx,
              modelCenterY: modelCy,
              modelCenterZ: modelCz,
              modelMinY,
              volW,
              volH,
              volD,
              fovDeg: 46,
              aspect: cam.aspect || 1.5,
              fillRatio: 0.84,
              targetViewportAreaFraction
            });
      cam.fov = framing.fov;
      cam.near = framing.near;
      cam.far = framing.far;
      cam.updateProjectionMatrix();
      controlsRef.current.minDistance = framing.minDistance;
      controlsRef.current.maxDistance = framing.maxDistance;
      controlsRef.current.target.set(framing.target[0], framing.target[1], framing.target[2]);
      cam.position.set(framing.position[0], framing.position[1], framing.position[2]);
      controlsRef.current.update();
    } else if (controlsRef.current) {
      // Keep the camera & scene completely stationary while moving the model so the model itself
      // visibly glides through the land; only update close-up minDistance as scale changes.
      const minSpan = Math.max(0.12, Math.min(modelW, modelH, modelD));
      controlsRef.current.minDistance = Math.max(0.12, minSpan * 0.3);
    }
  }, [
    scId,
    sculpture,
    liveTransform,
    parcelVolume,
    siblingBoxes,
    showLandBounds,
    showEditGizmo,
    placementBlocked,
    autoRotate,
    autoRotateSpeed,
    fitMarginFraction,
    cleanShowcase,
    isometricFocus,
    cameraFocus,
    targetViewportAreaFraction,
    resetViewTick,
    dblClickFocusTick,
    liveCursor,
    height,
    fillHeight,
    modelBoundsVersion,
    ghostMeshVersion,
    hoveredSibling?.id
  ]);

  useEffect(() => {
    if (!cursorRef.current) return;
    if (liveCursor) {
      cursorRef.current.visible = true;
      cursorRef.current.position.set(liveCursor[0], liveCursor[1], liveCursor[2]);
      if (liveQuaternion) {
        cursorRef.current.quaternion.fromArray(liveQuaternion);
      }
    } else {
      cursorRef.current.visible = false;
    }
  }, [liveCursor, liveQuaternion]);

  const savedRotForHud = extractSculptureRotation(sculpture);
  const hudScale = Math.max(
    0.001,
    Number(liveTransform?.scale ?? extractSculptureScale(sculpture) ?? 1)
  );
  const hudPitch =
    liveTransform?.pitch !== undefined ? Number(liveTransform.pitch) : savedRotForHud.pitch;
  const hudRoll =
    liveTransform?.roll !== undefined ? Number(liveTransform.roll) : savedRotForHud.roll;
  const hudDy = Math.max(0, Number(liveTransform?.dy ?? sculpture?.anchorOffset?.dy ?? 0));
  const hudBaseDims =
    modelBoundsVersion > 0
      ? modelBaseSizeRef.current || { width: 1.4, height: 1.4, depth: 1.4 }
      : extractSculptureBaseDimensions(sculpture);
  const hudDims = computeRotatedBoxDimensions({
    width: hudBaseDims.width,
    height: hudBaseDims.height,
    depth: hudBaseDims.depth,
    yaw: 0,
    pitch: hudPitch,
    roll: hudRoll,
    scale: hudScale
  });
  const isTilted = Math.abs(hudPitch) > 0.05 || Math.abs(hudRoll) > 0.05;
  const resolvedCameraMode = showLandBounds
    ? cameraFocus === 'land'
      ? 'land'
      : 'model-in-land'
    : isometricFocus
    ? 'isometric'
    : 'solo';

  const showGhostSiblingsBar = showLandBounds && (siblingBoxes || []).length > 0;
  const showBottomLeftControls = !minimalMobileHud && Boolean(cornerBottomLeft);
  const showOwnerCalloutActions = !minimalMobileHud && Boolean(isOwner);
  const calloutSeedItems = effectiveShowCallouts
    ? [
        {
          id: scId || 'primary',
          title: sculpture?.title || '3D Artwork',
          isPrimary: true,
          canEdit: false,
          extraWidthPx: showOwnerCalloutActions ? 92 : 0,
          targetX: 380,
          targetY: Math.round((typeof height === 'number' ? height : 420) * 0.52),
          visible: true
        },
        ...(showLandBounds
          ? (siblingBoxes || [])
              .filter((sib) => sib?.id)
              .map((sib, idx) => ({
                id: sib.id,
                title: sib.title || 'Artwork',
                isPrimary: false,
                canEdit: Boolean(sib.canEdit && onSelectSibling),
                targetX: idx % 2 === 0 ? 250 : 510,
                targetY: Math.round((typeof height === 'number' ? height : 420) * 0.44) + idx * 24,
                visible: true
              }))
          : [])
      ]
    : [];
  const initialCallouts =
    calloutSeedItems.length > 0
      ? computeViewerArtworkCallouts({
          items: calloutSeedItems,
          viewportWidth: 760,
          viewportHeight: typeof height === 'number' ? Math.max(220, height) : 440,
          reservedRects: buildViewerHudReservedRects({
            viewportWidth: 760,
            viewportHeight: typeof height === 'number' ? Math.max(220, height) : 440,
            hasTopLeft: Boolean(
              viewLabel || showEditGizmo || (showVerticalHeightBadge && isTilted) || cornerTopLeftExtra
            ),
            hasTopRight: Boolean(cornerTopRight),
            hasBottomLeft: Boolean(showBottomLeftControls || showGhostSiblingsBar),
            hasBottomRight: Boolean(showEditGizmo || hoveredSibling)
          })
        })
      : [];

  return (
    <div
      ref={wrapRef}
      className={`sculpture-viewer-wrap ${fillHeight ? 'is-fill-height' : ''} ${
        minimalMobileHud ? 'is-mobile-clean-hud' : ''
      }`.trim()}
      data-testid="sculpture-viewer-3d"
      data-camera-mode={resolvedCameraMode}
      data-camera-focus={cameraFocus}
      data-mobile-clean-hud={minimalMobileHud ? 'true' : 'false'}
      data-art-callouts={effectiveShowCallouts ? 'on' : 'off'}
      data-target-viewport-area={
        targetViewportAreaFraction ? String(targetViewportAreaFraction) : ''
      }
      data-land-bounds-preview={showLandBounds ? 'on' : 'off'}
      data-edit-gizmo={showEditGizmo ? 'on' : 'off'}
      data-face-balls={showEditGizmo ? String(GIZMO_FACE_BALL_FACES.length) : '0'}
      data-axis-guide={showEditGizmo ? axisGuideState.faceId : ''}
      data-axis-guide-mode={showEditGizmo ? axisGuideState.mode : ''}
      data-red-stem="removed"
      data-model-status={modelStatus}
      data-model-format={scFormat || 'voxel'}
      data-unit-system={unitSystem}
      data-measured-height-m={hudDims.effH.toFixed(3)}
      data-ghost-count={showLandBounds ? (siblingBoxes || []).length : 0}
      data-seamless-bottom={seamlessBottom ? 'true' : 'false'}
      style={{
        position: 'relative',
        width: '100%',
        height: fillHeight ? '100%' : height,
        borderRadius: seamlessBottom ? '12px 12px 0 0' : 12,
        overflow: 'hidden',
        border: `1px solid ${
          placementBlocked
            ? 'rgba(255, 77, 109, 0.7)'
            : showLandBounds || showEditGizmo
            ? 'rgba(0, 245, 212, 0.45)'
            : 'var(--border)'
        }`,
        ...(seamlessBottom ? { borderBottom: 'none' } : {})
      }}
    >
      <div
        ref={hostRef}
        data-testid="sculpture-viewer-canvas-host"
        style={{ width: '100%', height: '100%' }}
        onClick={() => {
          // In non-WebGL / headless environments where Three.js canvas isn't mounted, clicking the model area opens Modify
          if (!hasWebglRendererRef.current && onModelClickRef.current) {
            onModelClickRef.current();
          }
        }}
      />

      {/* Artwork Leader-Line & Label Callouts Pointing Directly to the Art on the Land */}
      {effectiveShowCallouts && initialCallouts.length > 0 && (
        <>
          <svg
            ref={calloutSvgRef}
            className="viewer-art-callout-svg"
            data-testid="viewer-art-callout-svg"
            viewBox={`0 0 760 ${typeof height === 'number' ? Math.max(220, height) : 440}`}
            preserveAspectRatio="none"
            aria-hidden="true"
          >
            {initialCallouts.map((c) => (
              <g
                key={c.id}
                ref={(el) => {
                  if (el) calloutLineElsRef.current.set(c.id, el);
                  else calloutLineElsRef.current.delete(c.id);
                }}
                className={`viewer-art-leader-group ${c.isPrimary ? 'is-primary' : 'is-sibling'}`}
                data-testid="viewer-art-leader-line"
                data-artwork-id={c.id}
                data-primary={c.isPrimary ? 'true' : 'false'}
                data-callout-side={c.side}
              >
                <polyline className="viewer-art-leader-halo" points={c.polylinePoints} fill="none" />
                <polyline className="viewer-art-leader-stem" points={c.polylinePoints} fill="none" />
                <polygon className="viewer-art-leader-arrow" points={c.arrowPoints || ''} />
                <circle
                  className="viewer-art-leader-dot"
                  cx={c.targetX}
                  cy={c.targetY}
                  r={c.isPrimary ? 3.5 : 2.6}
                />
              </g>
            ))}
          </svg>
          <div className="viewer-art-callout-layer" data-testid="viewer-art-callout-layer">
            {initialCallouts.map((c) =>
              c.isPrimary ? (
                <div
                  key={c.id}
                  ref={(el) => {
                    if (el) calloutPillElsRef.current.set(c.id, el);
                    else calloutPillElsRef.current.delete(c.id);
                  }}
                  className={`viewer-art-callout-pill is-primary ${
                    showOwnerCalloutActions ? 'is-owner' : ''
                  }`.trim()}
                  data-testid="viewer-art-callout-label"
                  data-artwork-id={c.id}
                  data-primary="true"
                  data-owner={showOwnerCalloutActions ? 'true' : undefined}
                  data-callout-side={c.side}
                  style={{ transform: `translate3d(${c.pillX}px, ${c.pillY}px, 0)` }}
                  title={c.title}
                >
                  <span className="viewer-art-callout-icon" aria-hidden="true">🧊</span>
                  <ScrollingCalloutTitle
                    text={c.title || c.displayTitle}
                    className="viewer-art-callout-text"
                  />
                  {showOwnerCalloutActions && (
                    <span
                      className="viewer-art-callout-actions"
                      data-testid="viewer-art-callout-owner-actions"
                      onPointerDown={(e) => e.stopPropagation()}
                      onMouseDown={(e) => e.stopPropagation()}
                      onClick={(e) => e.stopPropagation()}
                    >
                      {onEditArtwork && (
                        <button
                          type="button"
                          className="viewer-art-callout-action-btn"
                          data-testid="viewer-art-callout-edit-btn"
                          aria-label={`Edit ${c.title}`}
                          title={`Edit "${c.title}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onEditArtwork();
                          }}
                        >
                          ✏️
                        </button>
                      )}
                      {onRequestDeleteArtwork && (
                        <button
                          type="button"
                          className="viewer-art-callout-action-btn is-danger"
                          data-testid="viewer-art-callout-delete-btn"
                          aria-label={`Delete ${c.title}`}
                          title={`Delete "${c.title}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onRequestDeleteArtwork();
                          }}
                        >
                          🗑️
                        </button>
                      )}
                      {onCopyArtworkLink && (
                        <button
                          type="button"
                          className={`viewer-art-callout-action-btn ${
                            linkCopied ? 'is-copied' : ''
                          }`.trim()}
                          data-testid="viewer-art-callout-copy-btn"
                          aria-label={`Share ${c.title}`}
                          title={`Share "${c.title}"`}
                          onClick={(e) => {
                            e.stopPropagation();
                            onCopyArtworkLink();
                          }}
                        >
                          {linkCopied ? '✓' : <ShareIcon size={15} />}
                        </button>
                      )}
                    </span>
                  )}
                </div>
              ) : (
                <button
                  key={c.id}
                  type="button"
                  ref={(el) => {
                    if (el) calloutPillElsRef.current.set(c.id, el);
                    else calloutPillElsRef.current.delete(c.id);
                  }}
                  className={`viewer-art-callout-pill is-sibling ${
                    c.canEdit ? 'is-editable' : 'is-readonly'
                  }`}
                  data-testid={`viewer-art-callout-label-${c.id}`}
                  data-artwork-id={c.id}
                  data-primary="false"
                  data-callout-side={c.side}
                  disabled={!c.canEdit || Boolean(switchingSiblingId)}
                  style={{ transform: `translate3d(${c.pillX}px, ${c.pillY}px, 0)` }}
                  onClick={() => {
                    if (c.canEdit) onSelectSibling?.(c.id);
                  }}
                  title={
                    c.canEdit
                      ? `Save current edits and switch to "${c.title}"`
                      : `"${c.title}" on this land`
                  }
                >
                  <span className="viewer-art-callout-icon" aria-hidden="true">
                    {c.canEdit ? '👻' : '🔒'}
                  </span>
                  <ScrollingCalloutTitle
                    text={c.title || c.displayTitle}
                    className="viewer-art-callout-text"
                  />
                </button>
              )
            )}
          </div>
        </>
      )}

      {/* Mobile clean top-left label ("Model") + editing instructions (i) & top-right Reset Origin View emoji button */}
      {minimalMobileHud && (viewLabel || showEditGizmo) && (
        <div
          className="viewport-corner-view-label-group"
          data-testid="mobile-viewer-top-left-group"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
        >
          {viewLabel && (
            <span
              className="viewport-corner-view-label"
              data-testid="viewer-view-label"
              aria-label={`${viewLabel} view`}
            >
              <XeroIcon emoji="🧊" size={12} />
              <span>{viewLabel}</span>
            </span>
          )}
          {showEditGizmo && (
            <span className="viewer-gizmo-info-tip" data-testid="sculpture-gizmo-info-tip">
              <InfoTip
                title="3D Editing Controls"
                mode="popover"
                align="left"
              >
                <div className="viewer-gizmo-instructions-body" data-testid="sculpture-gizmo-instructions">
                  <div>🔴 <strong>Face Balls (arrow):</strong> Pull / push along arrow</div>
                  <div>🟡 <strong>Corner Balls (ring):</strong> Drag corner to scale</div>
                  <div>🔵 <strong>Vertical Corner Bars:</strong> Drag to rotate (Yaw)</div>
                  <div>🟢 <strong>Horizontal Edge Bars:</strong> Drag to tilt up/down</div>
                </div>
              </InfoTip>
            </span>
          )}
        </div>
      )}
      {minimalMobileHud && typeof onMobileResetOrigin === 'function' && (
        <button
          type="button"
          className="btn viewport-reset-origin-btn"
          data-testid="mobile-model-reset-origin-btn"
          aria-label="Reset model origin view"
          title="Reset to origin view"
          onPointerDown={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
          onMouseDown={(e) => e.stopPropagation()}
          onClick={(e) => {
            e.stopPropagation();
            onMobileResetOrigin();
          }}
        >
          <XeroIcon emoji="🎯" size={16} />
        </button>
      )}

      {/* Top-Left Corner: Model label, editing controls "(i)", vertical height & telemetry (hidden on mobile) */}
      {!minimalMobileHud &&
        (viewLabel || showEditGizmo || (showVerticalHeightBadge && isTilted) || cornerTopLeftExtra) && (
        <div className="viewer-corner-stack is-top-left" data-testid="sculpture-viewer-corner-tl">
          {(viewLabel || showEditGizmo) && (
            <div
              className="viewer-corner-label-row"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
            >
              {viewLabel && (
                <span
                  className="viewer-corner-pill is-view-label"
                  data-testid="viewer-view-label"
                  aria-label={`${viewLabel} view`}
                >
                  <XeroIcon emoji="🧊" size={11} /> {viewLabel}
                </span>
              )}
              {showEditGizmo && (
                <span className="viewer-gizmo-info-tip" data-testid="sculpture-gizmo-info-tip">
                  <InfoTip
                    title="3D Editing Controls"
                    mode="popover"
                    align="left"
                  >
                    <div
                      className="viewer-gizmo-instructions-body"
                      data-testid="sculpture-gizmo-instructions"
                    >
                      <div>🔴 <strong>Face Balls (arrow):</strong> Pull / push forward, back, side, or up</div>
                      <div>🟡 <strong>Corner Balls (ring):</strong> Scale artwork</div>
                      <div>🔵 <strong>Vertical Corner Bars:</strong> Rotate (Yaw)</div>
                      <div>🟢 <strong>Horizontal Edge Bars:</strong> Tilt Up/Down</div>
                    </div>
                  </InfoTip>
                </span>
              )}
            </div>
          )}
          {showVerticalHeightBadge && (showEditGizmo || isTilted) && (
            <div
              className="sculpture-vertical-ruler-badge mono"
              data-testid="sculpture-vertical-height-badge"
              title="Live measured vertical height at current rotation & scale"
            >
              <span>↕ Height: {formatShortLength(hudDims.effH, unitSystem)}</span>
              {hudDy > 0.01 && (
                <span className="sculpture-ruler-sep">
                  · Top: {formatShortLength(hudDy + hudDims.effH, unitSystem)}
                </span>
              )}
              {isTilted && (
                <span className="sculpture-ruler-tilt">
                  · Tilt X {Math.round(hudPitch)}° / Z {Math.round(hudRoll)}°
                </span>
              )}
            </div>
          )}
          {cornerTopLeftExtra}
        </div>
      )}

      {/* Top-Right Corner: Valuable model & NFT stats tucked neatly into corner (hidden on mobile for clean 3D view) */}
      {!minimalMobileHud && cornerTopRight && (
        <div className="viewer-corner-stack is-top-right" data-testid="sculpture-viewer-corner-tr">
          {cornerTopRight}
        </div>
      )}

      {webglError && !webglNoticeDismissed && (
        <WebglPausedInlineNotice
          errorMessage={webglError}
          title="3D Preview Paused"
          showRefresh
          testId="sculpture-viewer-webgl-notice"
          onRetry={() => {
            setWebglError('');
            setWebglNoticeDismissed(false);
            setWebglRetryNonce((n) => n + 1);
          }}
          onDismiss={() => setWebglNoticeDismissed(true)}
        />
      )}

      {!webglError && scFormat && modelStatus === 'loading' && (
        <div
          className="sculpture-viewer-status-pill is-loading"
          data-testid="sculpture-viewer-loading"
          role="status"
          aria-live="polite"
        >
          <div className="land-models-loading-orbit is-compact" aria-hidden="true">
            <span className="land-models-loading-pulse" />
            <SprayCanPendingLoader size={34} testId="viewer-model-spray-loader" />
          </div>
          <div className="land-models-loading-meta is-always-visible">
            <span className="land-models-loading-text">
              Loading {scFormat.toUpperCase()} 3D model…
            </span>
            <span className="land-models-loading-bar" aria-hidden="true" />
          </div>
        </div>
      )}
      {scFormat && modelStatus === 'error' && (
        <div
          className="sculpture-viewer-status-pill is-error"
          data-testid="sculpture-viewer-error"
          role="alert"
        >
          {modelErrorMsg || `Could not load ${scFormat.toUpperCase()} 3D model`}
        </div>
      )}

      {/* Bottom Unified Dock: Buttons strictly ABOVE the single-line horizontally scrollable ghost items strip */}
      {(showBottomLeftControls ||
        showGhostSiblingsBar ||
        onUndoEdit ||
        onRedoEdit ||
        onSaveArtwork ||
        (!minimalMobileHud && (gizmoStatusText || hoveredSibling))) && (
        <div
          className={`viewer-bottom-dock ${
            showGhostSiblingsBar ? 'has-ghost-bar' : ''
          } ${onUndoEdit || onRedoEdit || onSaveArtwork ? 'has-edit-actions' : ''}`.trim()}
          data-testid={
            showBottomLeftControls || showGhostSiblingsBar
              ? 'sculpture-viewer-corner-bl'
              : 'viewer-bottom-dock'
          }
          data-viewer-bottom-dock="true"
        >
          {/* Active transient drag/ghost readout above the buttons row (desktop only) */}
          {!minimalMobileHud && (gizmoStatusText || hoveredSibling) && (
            <div
              className={`sculpture-gizmo-hud-chip is-dragging is-docked ${
                showBottomLeftControls || showGhostSiblingsBar ? 'is-corner-br' : ''
              } ${onSaveArtwork || onUndoEdit || onRedoEdit ? 'has-edit-actions' : ''}`.trim()}
              data-testid="sculpture-gizmo-hud"
            >
              {gizmoStatusText
                ? gizmoStatusText
                : hoveredSibling.canEdit && onSelectSibling
                ? `👻 Click to save & edit "${hoveredSibling.title}"`
                : `👻 "${hoveredSibling.title}" (view-only ghost)`}
            </div>
          )}

          {/* Row 1: Camera / Bounds / Gizmo controls (left, desktop) + Undo / Redo / Save buttons (right) */}
          {(showBottomLeftControls || onUndoEdit || onRedoEdit || onSaveArtwork) && (
            <div className="viewer-bottom-actions-row" data-testid="viewer-bottom-actions-row">
              {showBottomLeftControls && (
                <div
                  className="viewer-bottom-left-controls-slot"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  {cornerBottomLeft}
                </div>
              )}

              {(onUndoEdit || onRedoEdit || onSaveArtwork) && (
                <div
                  className="viewer-corner-edit-actions"
                  data-testid="sculpture-viewer-edit-actions"
                  role="toolbar"
                  aria-label="Model editing actions"
                  onPointerDown={(e) => e.stopPropagation()}
                  onTouchStart={(e) => e.stopPropagation()}
                  onMouseDown={(e) => e.stopPropagation()}
                >
                  {typeof onUndoEdit === 'function' && (
                    <button
                      type="button"
                      className="btn viewer-edit-action-btn"
                      data-testid="viewer-undo-btn"
                      disabled={!canUndoEdit || savingArtwork}
                      aria-label="Undo edit"
                      title="Undo (Ctrl+Z)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onUndoEdit();
                      }}
                    >
                      <XeroIcon emoji="↩️" size={minimalMobileHud ? 22 : 26} />
                    </button>
                  )}
                  {typeof onRedoEdit === 'function' && (
                    <button
                      type="button"
                      className="btn viewer-edit-action-btn"
                      data-testid="viewer-redo-btn"
                      disabled={!canRedoEdit || savingArtwork}
                      aria-label="Redo edit"
                      title="Redo (Ctrl+Shift+Z)"
                      onClick={(e) => {
                        e.stopPropagation();
                        onRedoEdit();
                      }}
                    >
                      <XeroIcon emoji="↪️" size={minimalMobileHud ? 22 : 26} />
                    </button>
                  )}
                  {typeof onSaveArtwork === 'function' && (
                    <button
                      type="button"
                      className={`btn viewer-edit-action-btn is-save ${
                        hasUnsavedChanges ? 'btn-primary is-dirty is-flashing-save' : ''
                      }`.trim()}
                      data-testid="viewer-save-btn"
                      data-flashing={hasUnsavedChanges && !savingArtwork ? 'true' : 'false'}
                      disabled={!canSaveArtwork || savingArtwork}
                      aria-label="Save artwork changes"
                      title={
                        savingArtwork
                          ? 'Saving…'
                          : hasUnsavedChanges
                          ? 'Unsaved edits — click to Save Artwork Changes'
                          : 'Save Artwork Changes'
                      }
                      onClick={(e) => {
                        e.stopPropagation();
                        onSaveArtwork();
                      }}
                    >
                      {savingArtwork ? (
                        <SprayCanPendingLoader
                          size={minimalMobileHud ? 20 : 24}
                          testId="viewer-save-spray-loader"
                        />
                      ) : (
                        <XeroIcon emoji="💾" size={minimalMobileHud ? 22 : 26} />
                      )}
                    </button>
                  )}
                </div>
              )}
            </div>
          )}

          {/* Row 2 (strictly below buttons): Single-line horizontally scrollable ghost items bar */}
          {showGhostSiblingsBar && (
            <div
              className="viewer-ghost-siblings-bar"
              data-testid="viewer-ghost-siblings-bar"
              data-layout="below-actions-single-row"
              role="group"
              aria-label="Scene ghost artworks on this land"
              onPointerDown={(e) => e.stopPropagation()}
              onTouchStart={(e) => e.stopPropagation()}
              onMouseDown={(e) => e.stopPropagation()}
              onWheel={(e) => {
                const el = e.currentTarget;
                if (el && el.scrollWidth > el.clientWidth + 1) {
                  const delta = Math.abs(e.deltaX) > Math.abs(e.deltaY) ? e.deltaX : e.deltaY;
                  if (delta !== 0) {
                    el.scrollLeft += delta;
                    e.stopPropagation();
                  }
                }
              }}
            >
              <span
                className="viewer-ghost-bar-label"
                title={
                  siblingBoxes.some((s) => s.canEdit) && onSelectSibling
                    ? 'Tap any ghost item to save current edits and switch'
                    : 'Other items on this land'
                }
              >
                👻{' '}
                {siblingBoxes.some((s) => s.canEdit) && onSelectSibling
                  ? minimalMobileHud
                    ? 'Edit:'
                    : 'Click ghost to save & edit:'
                  : minimalMobileHud
                  ? 'Ghosts:'
                  : 'Scene ghosts:'}
              </span>
              {siblingBoxes.map((sib) => {
                const canEditSib = Boolean(sib.canEdit && onSelectSibling);
                const isSwitching = switchingSiblingId === sib.id;
                const isHover = hoveredSibling?.id === sib.id;
                return (
                  <button
                    key={sib.id}
                    type="button"
                    className={`viewer-ghost-chip ${canEditSib ? 'is-editable' : 'is-readonly'} ${
                      isHover ? 'is-hovered' : ''
                    } ${sib.wasPushed ? 'is-pushed' : ''} ${sib.isColliding ? 'is-colliding' : ''}`.trim()}
                    data-testid={`viewer-ghost-chip-${sib.id}`}
                    data-sibling-id={sib.id}
                    data-can-edit={canEditSib ? 'true' : 'false'}
                    disabled={!canEditSib || Boolean(switchingSiblingId)}
                    onMouseEnter={() =>
                      setHoveredSibling({
                        id: sib.id,
                        title: sib.title || 'Artwork',
                        canEdit: Boolean(sib.canEdit)
                      })
                    }
                    onMouseLeave={() =>
                      setHoveredSibling((prev) => (prev?.id === sib.id ? null : prev))
                    }
                    onClick={() => {
                      if (canEditSib) onSelectSibling?.(sib.id);
                    }}
                    title={
                      canEditSib
                        ? `Save current edits and switch live to edit "${sib.title || 'Artwork'}"`
                        : `"${sib.title || 'Artwork'}" — view-only ghost`
                    }
                  >
                    <span>{canEditSib ? '👻' : '🔒'}</span>
                    <span className="viewer-ghost-chip-title">
                      {isSwitching ? (
                        <SprayCanPendingLoader size={14} label="Saving & switching…" testId="viewer-switch-spray-loader" />
                      ) : (
                        sib.title || 'Artwork'
                      )}
                    </span>
                  </button>
                );
              })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
