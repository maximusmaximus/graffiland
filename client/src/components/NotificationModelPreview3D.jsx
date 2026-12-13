import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { api, resolveApiUrl } from '../utils/api.js';
import { loadCustomModelObject, registerKtx2Renderer } from '../utils/customModelLoader.js';
import {
  applyUnifiedRendererSettings,
  attachUnifiedStudioLighting,
  computeFullModelCameraDistance,
  groundAndCenterObject3D,
  MODEL_RENDER_CONTINUITY,
  normalizeMaterialContinuity
} from '../utils/modelRenderContinuity.js';
import { buildPendingPreviewSculpture } from '../utils/pendingApprovalPreview.js';
import {
  projectVoxelsToIsoCubes,
  resolveDirectPreviewUrl
} from '../utils/sculptureThumbnailRenderer.js';
import { buildVoxelGroup, disposeObject3D } from './VoxelEngine3D.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import WebglPausedInlineNotice from './WebglPausedInlineNotice.jsx';
import XeroIcon from './XeroIcon.jsx';

// Cap simultaneous live interactive WebGL canvases inside notification lists so mobile
// browsers never exceed WebGL context limits when many pending approvals stack up.
const MAX_LIVE_MOBILE_CONTEXTS = 2;
const MAX_LIVE_DESKTOP_CONTEXTS = 3;

/** @type {Array<{ id: string, evict: () => void }>} */
const activeSlotQueue = [];

function getMaxLiveSlots() {
  if (typeof window === 'undefined') return MAX_LIVE_MOBILE_CONTEXTS;
  const coarse =
    typeof window.matchMedia === 'function' && window.matchMedia('(pointer: coarse)').matches;
  return coarse || window.innerWidth <= 768 ? MAX_LIVE_MOBILE_CONTEXTS : MAX_LIVE_DESKTOP_CONTEXTS;
}

function claimLiveWebglSlot(id, evictFn) {
  const existingIdx = activeSlotQueue.findIndex((s) => s.id === id);
  if (existingIdx >= 0) {
    const [existing] = activeSlotQueue.splice(existingIdx, 1);
    existing.evict = evictFn;
    activeSlotQueue.push(existing);
    return;
  }
  const maxSlots = getMaxLiveSlots();
  while (activeSlotQueue.length >= maxSlots) {
    const oldest = activeSlotQueue.shift();
    if (oldest && typeof oldest.evict === 'function') {
      try {
        oldest.evict();
      } catch {
        // ignore eviction errors
      }
    }
  }
  activeSlotQueue.push({ id, evict: evictFn });
}

function releaseLiveWebglSlot(id) {
  const idx = activeSlotQueue.findIndex((s) => s.id === id);
  if (idx >= 0) activeSlotQueue.splice(idx, 1);
}

/**
 * Interactive inline 3D model preview embedded inside pending approval notifications
 * (below the message text, above the Approve/Reject/Preview/Open Land buttons).
 *
 * UX rules:
 * - Frames the ENTIRE 3D model cleanly using our unified cross-device lighting & framing.
 * - Thumb/mouse drag rotates freely around the model (yaw + clamped pitch).
 * - Zoom is strictly disabled (no wheel zoom, no pinch-zoom) so scrolling remains natural.
 * - Tapping/clicking without dragging opens the Full Preview view (and closing that view
 *   returns the user back to Notifications where they came from).
 */
export default function NotificationModelPreview3D({
  request,
  previewSculpture = null,
  onOpenFullPreview
}) {
  const [hydratedReq, setHydratedReq] = useState(null);
  const directSculpture = useMemo(() => {
    if (previewSculpture) return previewSculpture;
    const srcReq = hydratedReq || request;
    if (!srcReq) return null;
    return buildPendingPreviewSculpture(srcReq, { allowFallbackCoords: true });
  }, [previewSculpture, hydratedReq, request]);

  useEffect(() => {
    if (directSculpture || !request?.id || typeof api.getSignatureRequest !== 'function') {
      return undefined;
    }
    let cancelled = false;
    api
      .getSignatureRequest(request.id)
      .then((res) => {
        if (cancelled) return;
        const fullReq = res?.request || res;
        if (fullReq?.id) setHydratedReq(fullReq);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [directSculpture, request?.id]);

  const sculpture = directSculpture;

  const slotId = useMemo(
    () => `notif-3d:${request?.id || sculpture?.id || 'item'}`,
    [request?.id, sculpture?.id]
  );

  const fallbackImgUrl = useMemo(() => {
    if (!sculpture) return '';
    return resolveDirectPreviewUrl(sculpture) || '';
  }, [sculpture]);

  const fallbackIsoCubes = useMemo(() => {
    if (!sculpture || fallbackImgUrl) return [];
    if (!Array.isArray(sculpture.voxels) || sculpture.voxels.length === 0) return [];
    return projectVoxelsToIsoCubes(sculpture.voxels, { width: 320, height: 170, maxCubes: 120 });
  }, [sculpture, fallbackImgUrl]);

  const hostRef = useRef(null);
  const canvasHostRef = useRef(null);
  const rendererRef = useRef(null);
  const dragStateRef = useRef({
    active: false,
    pointerId: null,
    startX: 0,
    startY: 0,
    lastX: 0,
    lastY: 0,
    movedPx: 0,
    activePointers: new Set()
  });
  const orbitRef = useRef({
    yaw: MODEL_RENDER_CONTINUITY.defaultPreviewYawRad,
    pitch: MODEL_RENDER_CONTINUITY.defaultPreviewPitchRad,
    userInteracted: false
  });

  const [inView, setInView] = useState(() => typeof IntersectionObserver !== 'function');
  const [liveActive, setLiveActive] = useState(false);
  const [loading3d, setLoading3d] = useState(false);
  const [webglReady, setWebglReady] = useState(false);
  const [webglFailed, setWebglFailed] = useState(false);
  const [webglErrorMsg, setWebglErrorMsg] = useState('');
  const [webglNoticeDismissed, setWebglNoticeDismissed] = useState(false);
  const [webglRetryNonce, setWebglRetryNonce] = useState(0);
  const [snapshotUrl, setSnapshotUrl] = useState('');

  const captureSnapshotBeforeEvict = useCallback(() => {
    try {
      const canvas = rendererRef.current?.domElement;
      if (canvas && canvas.width > 0 && canvas.height > 0) {
        const dataUrl = canvas.toDataURL('image/png');
        if (dataUrl && dataUrl.length > 100) {
          setSnapshotUrl(dataUrl);
        }
      }
    } catch {
      // ignore canvas readback errors
    }
  }, []);

  const activateLive = useCallback(() => {
    if (webglFailed) return;
    claimLiveWebglSlot(slotId, () => {
      captureSnapshotBeforeEvict();
      setLiveActive(false);
    });
    setLiveActive(true);
  }, [slotId, webglFailed, captureSnapshotBeforeEvict]);

  useEffect(() => {
    const node = hostRef.current;
    if (!node || typeof IntersectionObserver !== 'function') {
      setInView(true);
      return undefined;
    }
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries.some((e) => e.isIntersecting);
        setInView(visible);
      },
      { rootMargin: '120px' }
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, []);

  useEffect(() => {
    if (!sculpture) return undefined;
    if (inView && !webglFailed) {
      activateLive();
    } else if (!inView && liveActive) {
      captureSnapshotBeforeEvict();
      releaseLiveWebglSlot(slotId);
      setLiveActive(false);
    }
    return undefined;
  }, [inView, sculpture, webglFailed, liveActive, activateLive, captureSnapshotBeforeEvict, slotId]);

  useEffect(() => {
    return () => {
      releaseLiveWebglSlot(slotId);
    };
  }, [slotId]);

  useEffect(() => {
    if (!liveActive || !sculpture || webglFailed) return undefined;
    const mountEl = canvasHostRef.current;
    if (!mountEl) return undefined;

    let cancelled = false;
    let rafId = 0;
    let renderer = null;
    let scene = null;
    let camera = null;
    let studioRig = null;
    let modelGroup = null;
    let pedestalRing = null;
    let resizeObserver = null;

    const width = Math.max(200, Math.round(mountEl.clientWidth || 280));
    const height = Math.max(136, Math.round(mountEl.clientHeight || 156));

    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: true,
        preserveDrawingBuffer: true,
        powerPreference: 'default'
      });
    } catch (err) {
      setWebglErrorMsg(err?.message || 'Error creating WebGL context.');
      setWebglNoticeDismissed(false);
      setWebglFailed(true);
      setLiveActive(false);
      return undefined;
    }

    if (!renderer || !renderer.domElement) {
      setWebglErrorMsg('WebGL canvas unavailable.');
      setWebglNoticeDismissed(false);
      setWebglFailed(true);
      setLiveActive(false);
      return undefined;
    }

    const onContextLost = (ev) => {
      ev.preventDefault();
      setWebglErrorMsg('WebGL context lost while previewing 3D model.');
      setWebglNoticeDismissed(false);
      setWebglReady(false);
      setWebglFailed(true);
      setLiveActive(false);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

    rendererRef.current = renderer;
    applyUnifiedRendererSettings(renderer, { isMobile: true, maxDpr: 2 });
    renderer.setSize(width, height, false);
    renderer.domElement.className = 'notif-3d-preview-canvas';
    renderer.domElement.setAttribute('data-testid', 'notif-3d-preview-canvas');
    mountEl.innerHTML = '';
    mountEl.appendChild(renderer.domElement);
    registerKtx2Renderer(renderer);

    scene = new THREE.Scene();
    camera = new THREE.PerspectiveCamera(38, width / height, 0.05, 500);
    studioRig = attachUnifiedStudioLighting(scene, renderer, {
      includeEnvironment: true,
      enableShadows: false
    });

    const targetCenter = new THREE.Vector3(0, 0.5, 0);
    let orbitRadius = 2.6;

    const updateCamera = () => {
      if (!camera) return;
      const aspect = Math.max(0.5, (mountEl.clientWidth || width) / Math.max(1, mountEl.clientHeight || height));
      if (Math.abs(camera.aspect - aspect) > 0.01) {
        camera.aspect = aspect;
        camera.updateProjectionMatrix();
      }
      const { yaw, pitch } = orbitRef.current;
      const cosP = Math.cos(pitch);
      const x = targetCenter.x + orbitRadius * cosP * Math.sin(yaw);
      const y = targetCenter.y + orbitRadius * Math.sin(pitch);
      const z = targetCenter.z + orbitRadius * cosP * Math.cos(yaw);
      camera.position.set(x, y, z);
      camera.lookAt(targetCenter);
    };

    const mountFramedObject = (obj) => {
      if (cancelled || !scene || !obj) return;
      modelGroup = new THREE.Group();
      modelGroup.add(obj);
      normalizeMaterialContinuity(modelGroup, { maxAnisotropy: 4 });
      const { center, size, radius } = groundAndCenterObject3D(modelGroup);
      targetCenter.copy(center);

      const curW = Math.max(200, mountEl.clientWidth || width);
      const curH = Math.max(136, mountEl.clientHeight || height);
      orbitRadius = computeFullModelCameraDistance({
        radius,
        fovDeg: 38,
        aspect: curW / curH,
        padding: 1.28
      });

      const ringR = Math.max(0.35, Math.hypot(size.x, size.z) * 0.56);
      const ringGeo = new THREE.RingGeometry(ringR * 0.88, ringR, 40);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x00f5d4,
        transparent: true,
        opacity: 0.32,
        side: THREE.DoubleSide
      });
      pedestalRing = new THREE.Mesh(ringGeo, ringMat);
      pedestalRing.rotation.x = -Math.PI / 2;
      pedestalRing.position.y = 0.004;
      scene.add(pedestalRing);
      scene.add(modelGroup);

      updateCamera();
      setWebglReady(true);
      setLoading3d(false);
    };

    setLoading3d(true);

    const loadModel = async () => {
      try {
        const isCustom3d =
          sculpture.modelType === 'custom-3d' || Boolean(sculpture.customModel?.format);
        if (isCustom3d && sculpture.customModel) {
          const loaded = await loadCustomModelObject(sculpture, resolveApiUrl, {
            maxAnisotropy: 4,
            applyCustomScale: false
          });
          if (!cancelled && loaded?.object3d) {
            mountFramedObject(loaded.object3d);
          }
        } else if (Array.isArray(sculpture.voxels) && sculpture.voxels.length > 0) {
          const voxelGroup = buildVoxelGroup(sculpture.voxels, { scale: 1 });
          if (!cancelled && voxelGroup) {
            mountFramedObject(voxelGroup);
          }
        } else {
          setLoading3d(false);
        }
      } catch {
        if (!cancelled) {
          setLoading3d(false);
        }
      }
    };

    loadModel();

    if (typeof ResizeObserver === 'function') {
      resizeObserver = new ResizeObserver(() => {
        if (cancelled || !renderer || !camera || !mountEl) return;
        const w = Math.max(200, Math.round(mountEl.clientWidth || width));
        const h = Math.max(136, Math.round(mountEl.clientHeight || height));
        renderer.setSize(w, h, false);
        camera.aspect = w / h;
        camera.updateProjectionMatrix();
        updateCamera();
      });
      resizeObserver.observe(mountEl);
    }

    let lastTs = performance.now();
    const tick = (now) => {
      if (cancelled) return;
      const dt = Math.min(0.05, Math.max(0.001, (now - lastTs) / 1000));
      lastTs = now;
      if (!dragStateRef.current.active && !orbitRef.current.userInteracted) {
        orbitRef.current.yaw += dt * 0.34;
      }
      updateCamera();
      try {
        renderer.render(scene, camera);
      } catch {
        // ignore transient render failure
      }
      rafId = window.requestAnimationFrame(tick);
    };
    rafId = window.requestAnimationFrame(tick);

    return () => {
      cancelled = true;
      if (rafId) window.cancelAnimationFrame(rafId);
      resizeObserver?.disconnect?.();
      captureSnapshotBeforeEvict();
      if (modelGroup) disposeObject3D(modelGroup);
      if (pedestalRing) disposeObject3D(pedestalRing);
      studioRig?.dispose?.();
      try {
        renderer.domElement?.removeEventListener?.('webglcontextlost', onContextLost, false);
        renderer.dispose();
        renderer.forceContextLoss?.();
      } catch {
        // ignore teardown errors
      }
      if (rendererRef.current === renderer) rendererRef.current = null;
      if (mountEl) mountEl.innerHTML = '';
    };
  }, [liveActive, sculpture, webglFailed, webglRetryNonce, captureSnapshotBeforeEvict]);

  if (!sculpture) return null;

  const handlePointerDown = (e) => {
    e.stopPropagation();
    if (!liveActive && !webglFailed) {
      activateLive();
    }
    const ds = dragStateRef.current;
    ds.activePointers.add(e.pointerId ?? 'mouse');
    // Strictly disable pinch-zoom when >1 pointer touches the preview
    if (ds.activePointers.size > 1) {
      ds.active = false;
      return;
    }
    ds.active = true;
    ds.pointerId = e.pointerId ?? 'mouse';
    ds.startX = e.clientX;
    ds.startY = e.clientY;
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    ds.movedPx = 0;
    try {
      e.currentTarget?.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore in jsdom
    }
  };

  const handlePointerMove = (e) => {
    const ds = dragStateRef.current;
    if (!ds.active || ds.activePointers.size > 1) return;
    if ((e.pointerId ?? 'mouse') !== ds.pointerId) return;
    const dx = e.clientX - ds.lastX;
    const dy = e.clientY - ds.lastY;
    ds.lastX = e.clientX;
    ds.lastY = e.clientY;
    ds.movedPx += Math.hypot(dx, dy);
    if (ds.movedPx > 3) {
      orbitRef.current.userInteracted = true;
      orbitRef.current.yaw -= dx * 0.011;
      orbitRef.current.pitch = Math.max(
        0.08,
        Math.min(1.18, orbitRef.current.pitch + dy * 0.009)
      );
    }
  };

  const finishPointer = (e, triggerTap = false) => {
    const ds = dragStateRef.current;
    ds.activePointers.delete(e.pointerId ?? 'mouse');
    const wasTap = triggerTap && ds.active && ds.movedPx < 8 && ds.activePointers.size === 0;
    if ((e.pointerId ?? 'mouse') === ds.pointerId) {
      ds.active = false;
      ds.pointerId = null;
    }
    try {
      e.currentTarget?.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
    if (wasTap && typeof onOpenFullPreview === 'function') {
      e.stopPropagation();
      onOpenFullPreview(request);
    }
  };

  const staticPreviewSrc = snapshotUrl || fallbackImgUrl;
  const displayTitle = sculpture.title || request?.summaryTitle || '3D Model Preview';

  return (
    <div
      ref={hostRef}
      className="notif-3d-preview-stage"
      data-testid="notif-3d-preview-stage"
      data-request-id={request?.id || ''}
      data-zoom-disabled="true"
      data-orbit-enabled="true"
      data-live-3d={liveActive && webglReady ? 'true' : 'false'}
      role="button"
      tabIndex={0}
      aria-label={`Interactive 3D preview of ${displayTitle}. Drag to rotate, tap for full preview.`}
      onPointerDown={handlePointerDown}
      onPointerMove={handlePointerMove}
      onPointerUp={(e) => finishPointer(e, true)}
      onPointerCancel={(e) => finishPointer(e, false)}
      onKeyDown={(e) => {
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault();
          e.stopPropagation();
          onOpenFullPreview?.(request);
        }
      }}
    >
      <div ref={canvasHostRef} className="notif-3d-preview-canvas-host" />

      {(!liveActive || !webglReady) && staticPreviewSrc && (
        <img
          src={staticPreviewSrc}
          alt={displayTitle}
          className="notif-3d-preview-fallback-img"
          draggable={false}
        />
      )}

      {(!liveActive || !webglReady) && !staticPreviewSrc && fallbackIsoCubes.length > 0 && (
        <svg
          className="notif-3d-preview-fallback-img"
          viewBox="0 0 320 170"
          preserveAspectRatio="xMidYMid meet"
          aria-hidden="true"
        >
          {fallbackIsoCubes.map((cube, idx) => (
            <g key={idx}>
              <polygon points={cube.left} fill={cube.leftFill} />
              <polygon points={cube.right} fill={cube.rightFill} />
              <polygon points={cube.top} fill={cube.topFill} />
            </g>
          ))}
        </svg>
      )}

      {loading3d && !webglReady && !webglFailed && (
        <div className="notif-3d-preview-loading" aria-hidden="true">
          <SprayCanPendingLoader size={26} />
        </div>
      )}

      {webglFailed && !staticPreviewSrc && fallbackIsoCubes.length === 0 && !webglNoticeDismissed && (
        <WebglPausedInlineNotice
          errorMessage={webglErrorMsg}
          title="3D Preview Paused"
          summary="Your device paused 3D preview to free memory. Tap below for full view or retry."
          testId="notif-3d-webgl-notice"
          onRetry={() => {
            setWebglErrorMsg('');
            setWebglFailed(false);
            setWebglNoticeDismissed(false);
            setWebglRetryNonce((n) => n + 1);
          }}
          onDismiss={() => setWebglNoticeDismissed(true)}
        />
      )}

      <div className="notif-3d-preview-hud">
        {webglFailed ? (
          <WebglPausedInlineNotice
            errorMessage={webglErrorMsg}
            compact
            testId="notif-3d-webgl-pill"
            onRetry={() => {
              setWebglErrorMsg('');
              setWebglFailed(false);
              setWebglNoticeDismissed(false);
              setWebglRetryNonce((n) => n + 1);
            }}
          />
        ) : (
          <span className="notif-3d-preview-pill">
            <XeroIcon emoji="🔄" size={14} /> Drag to spin
          </span>
        )}
        <span className="notif-3d-preview-pill is-cta">
          <XeroIcon emoji="🔍" size={14} /> Tap for full preview
        </span>
      </div>
    </div>
  );
}
