import React, { useEffect, useMemo, useRef, useState } from 'react';
import * as THREE from 'three';
import { api, resolveApiUrl } from '../utils/api.js';
import { loadCustomModelObject, registerKtx2Renderer } from '../utils/customModelLoader.js';
import {
  applyUnifiedRendererSettings,
  attachUnifiedStudioLighting,
  computeFullModelCameraDistance,
  groundAndCenterObject3D,
  normalizeMaterialContinuity
} from '../utils/modelRenderContinuity.js';
import {
  encodeCanvasForProfile,
  PROFILE_MEDIA_DIMENSIONS
} from '../utils/profileImageHelper.js';
import { projectVoxelsToIsoCubes } from '../utils/sculptureThumbnailRenderer.js';
import { buildVoxelGroup, disposeObject3D } from './VoxelEngine3D.js';
import SprayCanPendingLoader from './SprayCanPendingLoader.jsx';
import WebglPausedInlineNotice from './WebglPausedInlineNotice.jsx';
import XeroIcon from './XeroIcon.jsx';

const STUDIO_BACKDROPS = [
  { id: 'cyber', label: 'Cyber', hex: '#081326', accent: '#00f5d4' },
  { id: 'neon', label: 'Neon', hex: '#140b26', accent: '#ff3e7f' },
  { id: 'sunset', label: 'Gold', hex: '#1a121b', accent: '#ffd166' },
  { id: 'emerald', label: 'Emerald', hex: '#071b19', accent: '#10b981' },
  { id: 'midnight', label: 'Midnight', hex: '#0a0f24', accent: '#60a5fa' }
];

const DIRECTION_PRESETS = [
  { id: 'front', label: 'Front', yawDeg: 0, pitchDeg: 18 },
  { id: 'three-quarter-r', label: '3/4 Right', yawDeg: 38, pitchDeg: 22 },
  { id: 'three-quarter-l', label: '3/4 Left', yawDeg: -38, pitchDeg: 22 },
  { id: 'side', label: 'Side', yawDeg: 90, pitchDeg: 16 },
  { id: 'back', label: 'Back', yawDeg: 180, pitchDeg: 18 },
  { id: 'top', label: 'Top', yawDeg: 28, pitchDeg: 58 }
];

// Minimal valid 1x1 PNG fallback solely for non-canvas headless/jsdom environments
const HEADLESS_FALLBACK_PNG =
  'data:image/png;base64,iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO7+8X8AAAAASUVORK5CYII=';

/**
 * Interactive high-quality 3D direction & framing studio editor allowing a user to pick
 * any 3D artwork/object they placed in SPRAY.LAND, choose the exact direction/angle & framing,
 * and render it in high resolution (512×512 Bio Image or 1200×400 Banner) for their profile.
 */
export default function ProfileObjectAngleEditor({
  sculpture,
  targetKind = 'avatar', // 'avatar' | 'header'
  onApplyImage,
  onCancel
}) {
  const dims =
    targetKind === 'header' ? PROFILE_MEDIA_DIMENSIONS.header : PROFILE_MEDIA_DIMENSIONS.avatar;
  const targetLabel = targetKind === 'header' ? 'Profile Banner' : 'Bio Image';

  const [hydratedSculpture, setHydratedSculpture] = useState(sculpture);
  const [hydrating, setHydrating] = useState(false);
  const [yawDeg, setYawDeg] = useState(38);
  const [pitchDeg, setPitchDeg] = useState(22);
  const [zoomFactor, setZoomFactor] = useState(1.0); // 0.65 (closer) .. 1.45 (wider)
  const [backdropId, setBackdropId] = useState('cyber');
  const [loading3d, setLoading3d] = useState(true);
  const [webglReady, setWebglReady] = useState(false);
  const [webglUnavailable, setWebglUnavailable] = useState(false);
  const [webglErrorMsg, setWebglErrorMsg] = useState('');
  const [webglNoticeDismissed, setWebglNoticeDismissed] = useState(false);
  const [webglRetryNonce, setWebglRetryNonce] = useState(0);
  const [renderingHq, setRenderingHq] = useState(false);
  const [renderError, setRenderError] = useState('');

  const mountRef = useRef(null);
  const sceneStateRef = useRef({
    renderer: null,
    scene: null,
    camera: null,
    targetCenter: new THREE.Vector3(0, 0.5, 0),
    baseRadius: 1.5,
    pedestalRing: null,
    modelRoot: null
  });
  const orbitRef = useRef({ yawDeg: 38, pitchDeg: 22, zoomFactor: 1.0, backdropHex: '#081326' });
  const dragRef = useRef({ active: false, pointerId: null, lastX: 0, lastY: 0 });

  const activeBackdrop = useMemo(
    () => STUDIO_BACKDROPS.find((b) => b.id === backdropId) || STUDIO_BACKDROPS[0],
    [backdropId]
  );

  orbitRef.current = {
    yawDeg,
    pitchDeg,
    zoomFactor,
    backdropHex: activeBackdrop.hex
  };

  // Hydrate full voxel / custom-3d details if the profile sculpture summary didn't include voxels
  useEffect(() => {
    setHydratedSculpture(sculpture);
    if (!sculpture?.id) return undefined;
    const isCustom3d = sculpture.modelType === 'custom-3d' || Boolean(sculpture.customModel?.format);
    const hasVoxels = Array.isArray(sculpture.voxels) && sculpture.voxels.length > 0;
    if (isCustom3d || hasVoxels || typeof api.getSculpture !== 'function') return undefined;

    let cancelled = false;
    setHydrating(true);
    api
      .getSculpture(sculpture.id)
      .then((res) => {
        if (cancelled) return;
        const full = res?.sculpture || res;
        if (full?.id) {
          setHydratedSculpture((prev) => ({ ...(prev || {}), ...full }));
        }
      })
      .catch(() => {})
      .finally(() => {
        if (!cancelled) setHydrating(false);
      });
    return () => {
      cancelled = true;
    };
  }, [sculpture]);

  const fallbackIsoCubes = useMemo(() => {
    const vox = hydratedSculpture?.voxels;
    if (!Array.isArray(vox) || vox.length === 0) return [];
    return projectVoxelsToIsoCubes(vox, {
      width: targetKind === 'header' ? 360 : 220,
      height: targetKind === 'header' ? 120 : 220,
      maxCubes: 160,
      yawDeg,
      pitchDeg: pitchDeg - 20
    });
  }, [hydratedSculpture?.voxels, targetKind, yawDeg, pitchDeg]);

  // Mount interactive 3D studio preview
  useEffect(() => {
    if (!hydratedSculpture || webglUnavailable) return undefined;
    const host = mountRef.current;
    if (!host) return undefined;

    let cancelled = false;
    let rafId = 0;
    let renderer = null;
    let scene = null;
    let camera = null;
    let studioRig = null;
    let modelGroup = null;
    let pedestalRing = null;

    const previewW = Math.max(220, Math.round(host.clientWidth || (targetKind === 'header' ? 420 : 240)));
    const previewH = Math.max(120, Math.round(host.clientHeight || (targetKind === 'header' ? 140 : 240)));

    try {
      renderer = new THREE.WebGLRenderer({
        antialias: true,
        alpha: false,
        preserveDrawingBuffer: true,
        powerPreference: 'high-performance'
      });
    } catch (err) {
      setWebglErrorMsg(err?.message || 'Error creating WebGL context.');
      setWebglNoticeDismissed(false);
      setWebglUnavailable(true);
      setLoading3d(false);
      return undefined;
    }

    if (!renderer?.domElement) {
      setWebglErrorMsg('WebGL canvas unavailable.');
      setWebglNoticeDismissed(false);
      setWebglUnavailable(true);
      setLoading3d(false);
      return undefined;
    }

    const onContextLost = (ev) => {
      ev.preventDefault();
      setWebglErrorMsg('WebGL context lost in 3D angle editor.');
      setWebglNoticeDismissed(false);
      setWebglReady(false);
      setWebglUnavailable(true);
    };
    renderer.domElement.addEventListener('webglcontextlost', onContextLost, false);

    applyUnifiedRendererSettings(renderer, { isMobile: false, maxDpr: 2 });
    renderer.setSize(previewW, previewH, false);
    renderer.domElement.className = 'profile-3d-editor-canvas';
    renderer.domElement.setAttribute('data-testid', 'profile-3d-editor-canvas');
    host.innerHTML = '';
    host.appendChild(renderer.domElement);
    registerKtx2Renderer(renderer);

    scene = new THREE.Scene();
    scene.background = new THREE.Color(orbitRef.current.backdropHex);
    camera = new THREE.PerspectiveCamera(36, dims.width / dims.height, 0.05, 500);
    studioRig = attachUnifiedStudioLighting(scene, renderer, {
      includeEnvironment: true,
      enableShadows: false
    });

    sceneStateRef.current = {
      renderer,
      scene,
      camera,
      targetCenter: new THREE.Vector3(0, 0.5, 0),
      baseRadius: 1.5,
      pedestalRing: null,
      modelRoot: null
    };

    const positionCamera = (cam, aspect) => {
      const st = sceneStateRef.current;
      const { yawDeg: yDeg, pitchDeg: pDeg, zoomFactor: zf } = orbitRef.current;
      const yaw = THREE.MathUtils.degToRad(yDeg);
      const pitch = THREE.MathUtils.degToRad(Math.max(-10, Math.min(72, pDeg)));
      const baseDist = computeFullModelCameraDistance({
        radius: st.baseRadius,
        fovDeg: 36,
        aspect,
        padding: targetKind === 'header' ? 1.16 : 1.18
      });
      const dist = Math.max(0.45, baseDist * Math.max(0.55, Math.min(1.65, zf)));
      const cosP = Math.cos(pitch);
      cam.aspect = aspect;
      cam.near = Math.max(0.02, dist * 0.01);
      cam.far = Math.max(250, dist * 14);
      cam.position.set(
        st.targetCenter.x + dist * cosP * Math.sin(yaw),
        st.targetCenter.y + dist * Math.sin(pitch),
        st.targetCenter.z + dist * cosP * Math.cos(yaw)
      );
      cam.lookAt(st.targetCenter);
      cam.updateProjectionMatrix();
    };

    const mountObject = (obj) => {
      if (cancelled || !scene || !obj) return;
      modelGroup = new THREE.Group();
      modelGroup.add(obj);
      normalizeMaterialContinuity(modelGroup, { maxAnisotropy: 8 });
      const { center, size, radius } = groundAndCenterObject3D(modelGroup);
      sceneStateRef.current.targetCenter.copy(center);
      sceneStateRef.current.baseRadius = radius;
      sceneStateRef.current.modelRoot = modelGroup;

      const ringR = Math.max(0.4, Math.hypot(size.x, size.z) * 0.58);
      const ringGeo = new THREE.RingGeometry(ringR * 0.88, ringR, 48);
      const ringMat = new THREE.MeshBasicMaterial({
        color: 0x00f5d4,
        transparent: true,
        opacity: 0.28,
        side: THREE.DoubleSide
      });
      pedestalRing = new THREE.Mesh(ringGeo, ringMat);
      pedestalRing.rotation.x = -Math.PI / 2;
      pedestalRing.position.y = 0.003;
      scene.add(pedestalRing);
      scene.add(modelGroup);
      sceneStateRef.current.pedestalRing = pedestalRing;

      positionCamera(camera, dims.width / dims.height);
      setWebglReady(true);
      setLoading3d(false);
    };

    setLoading3d(true);
    setRenderError('');

    const loadModel = async () => {
      try {
        const isCustom3d =
          hydratedSculpture.modelType === 'custom-3d' ||
          Boolean(hydratedSculpture.customModel?.format);
        if (isCustom3d && hydratedSculpture.customModel) {
          const loaded = await loadCustomModelObject(hydratedSculpture, resolveApiUrl, {
            maxAnisotropy: 8,
            applyCustomScale: false
          });
          if (!cancelled && loaded?.object3d) {
            mountObject(loaded.object3d);
            return;
          }
        }
        if (Array.isArray(hydratedSculpture.voxels) && hydratedSculpture.voxels.length > 0) {
          const voxelGroup = buildVoxelGroup(hydratedSculpture.voxels, { scale: 1 });
          if (!cancelled && voxelGroup) {
            mountObject(voxelGroup);
            return;
          }
        }
        if (!cancelled) setLoading3d(false);
      } catch (err) {
        if (!cancelled) {
          setLoading3d(false);
          setRenderError(err?.message || 'Could not load 3D object.');
        }
      }
    };

    loadModel();

    const tick = () => {
      if (cancelled) return;
      if (scene.background?.set) {
        scene.background.set(orbitRef.current.backdropHex);
      }
      positionCamera(camera, dims.width / dims.height);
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
      if (modelGroup) disposeObject3D(modelGroup);
      if (pedestalRing) disposeObject3D(pedestalRing);
      studioRig?.dispose?.();
      try {
        renderer.domElement?.removeEventListener?.('webglcontextlost', onContextLost, false);
        renderer.dispose();
        renderer.forceContextLoss?.();
      } catch {
        // ignore
      }
      sceneStateRef.current.renderer = null;
      sceneStateRef.current.scene = null;
      sceneStateRef.current.camera = null;
      if (host) host.innerHTML = '';
    };
  }, [hydratedSculpture, targetKind, dims.width, dims.height, webglUnavailable, webglRetryNonce]);

  const handlePointerDown = (e) => {
    e.stopPropagation();
    dragRef.current = {
      active: true,
      pointerId: e.pointerId ?? 'mouse',
      lastX: e.clientX,
      lastY: e.clientY
    };
    try {
      e.currentTarget?.setPointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handlePointerMove = (e) => {
    const dr = dragRef.current;
    if (!dr.active || (e.pointerId ?? 'mouse') !== dr.pointerId) return;
    const dx = e.clientX - dr.lastX;
    const dy = e.clientY - dr.lastY;
    dr.lastX = e.clientX;
    dr.lastY = e.clientY;
    setYawDeg((prev) => {
      const next = (prev - dx * 0.75) % 360;
      return next < -180 ? next + 360 : next > 180 ? next - 360 : Math.round(next);
    });
    setPitchDeg((prev) => Math.max(-8, Math.min(68, Math.round(prev + dy * 0.55))));
  };

  const handlePointerUp = (e) => {
    if ((e.pointerId ?? 'mouse') === dragRef.current.pointerId) {
      dragRef.current.active = false;
      dragRef.current.pointerId = null;
    }
    try {
      e.currentTarget?.releasePointerCapture?.(e.pointerId);
    } catch {
      // ignore
    }
  };

  const handleRenderHighQuality = async () => {
    if (renderingHq) return;
    setRenderingHq(true);
    setRenderError('');
    try {
      const st = sceneStateRef.current;
      // 1) Primary path: dedicated high-resolution WebGL render pass at exact target dimensions
      if (st.renderer && st.scene && st.camera) {
        const prevSize = new THREE.Vector2();
        st.renderer.getSize(prevSize);
        const prevDpr = st.renderer.getPixelRatio ? st.renderer.getPixelRatio() : 1;
        try {
          st.renderer.setPixelRatio(1);
          st.renderer.setSize(dims.width, dims.height, false);
          st.scene.background = new THREE.Color(activeBackdrop.hex);
          st.camera.aspect = dims.width / dims.height;
          st.camera.updateProjectionMatrix();
          st.renderer.render(st.scene, st.camera);
          const dataUrl = encodeCanvasForProfile(st.renderer.domElement, targetKind);
          onApplyImage?.(dataUrl, {
            sculptureId: hydratedSculpture?.id || '',
            yawDeg,
            pitchDeg,
            zoomFactor,
            backdropId,
            width: dims.width,
            height: dims.height
          });
          return;
        } finally {
          st.renderer.setPixelRatio(prevDpr);
          st.renderer.setSize(Math.max(120, prevSize.x), Math.max(100, prevSize.y), false);
        }
      }

      // 2) Graceful Canvas2D high-res fallback when WebGL is unavailable (software / headless / jsdom)
      if (typeof document !== 'undefined') {
        const canvas = document.createElement('canvas');
        canvas.width = dims.width;
        canvas.height = dims.height;
        const ctx = canvas.getContext ? canvas.getContext('2d') : null;
        if (ctx) {
          const grad = ctx.createLinearGradient(0, 0, dims.width, dims.height);
          grad.addColorStop(0, activeBackdrop.hex);
          grad.addColorStop(1, '#040914');
          ctx.fillStyle = grad;
          ctx.fillRect(0, 0, dims.width, dims.height);

          const cubes = projectVoxelsToIsoCubes(hydratedSculpture?.voxels || [], {
            width: dims.width,
            height: dims.height,
            maxCubes: 320,
            yawDeg,
            pitchDeg: pitchDeg - 20
          });
          for (const c of cubes) {
            for (const [ptsStr, fill] of [
              [c.left, c.leftFill],
              [c.right, c.rightFill],
              [c.top, c.topFill]
            ]) {
              const pts = ptsStr.split(' ').map((p) => p.split(',').map(Number));
              if (pts.length < 3) continue;
              ctx.beginPath();
              ctx.moveTo(pts[0][0], pts[0][1]);
              for (let i = 1; i < pts.length; i += 1) ctx.lineTo(pts[i][0], pts[i][1]);
              ctx.closePath();
              ctx.fillStyle = fill;
              ctx.fill();
            }
          }
          const dataUrl = encodeCanvasForProfile(canvas, targetKind);
          onApplyImage?.(dataUrl, {
            sculptureId: hydratedSculpture?.id || '',
            yawDeg,
            pitchDeg,
            zoomFactor,
            backdropId,
            width: dims.width,
            height: dims.height
          });
          return;
        }
      }

      // 3) JSDOM non-canvas test fallback
      onApplyImage?.(HEADLESS_FALLBACK_PNG, {
        sculptureId: hydratedSculpture?.id || '',
        yawDeg,
        pitchDeg,
        zoomFactor,
        backdropId,
        width: dims.width,
        height: dims.height
      });
    } catch (err) {
      setRenderError(err?.message || 'Could not render high-quality image.');
    } finally {
      setRenderingHq(false);
    }
  };

  if (!sculpture) return null;

  return (
    <div
      className="profile-3d-angle-editor"
      data-testid="profile-3d-angle-editor"
      data-target-kind={targetKind}
      data-render-dims={`${dims.width}x${dims.height}`}
      data-yaw-deg={String(yawDeg)}
      data-pitch-deg={String(pitchDeg)}
    >
      <div className="profile-3d-editor-head">
        <div className="profile-3d-editor-title">
          <XeroIcon emoji="🧊" size={16} />
          <span>
            Frame <strong>{hydratedSculpture?.title || '3D Object'}</strong> for {targetLabel}
          </span>
          <span className="badge teal mono" style={{ fontSize: 10 }}>
            HD {dims.width}×{dims.height}
          </span>
        </div>
        <button
          type="button"
          className="btn btn-xs"
          data-testid="profile-3d-editor-cancel-btn"
          onClick={onCancel}
        >
          ✕ Close
        </button>
      </div>

      <div
        className={`profile-3d-editor-stage is-${targetKind}`}
        data-testid="profile-3d-editor-stage"
        style={{ background: activeBackdrop.hex }}
        onPointerDown={handlePointerDown}
        onPointerMove={handlePointerMove}
        onPointerUp={handlePointerUp}
        onPointerCancel={handlePointerUp}
      >
        <div ref={mountRef} className="profile-3d-editor-canvas-host" />
        {!webglReady && fallbackIsoCubes.length > 0 && (
          <svg
            className="profile-3d-editor-fallback-svg"
            viewBox={targetKind === 'header' ? '0 0 360 120' : '0 0 220 220'}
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
        {(loading3d || hydrating) && !webglReady && !webglUnavailable && (
          <div className="profile-3d-editor-loading" aria-hidden="true">
            <SprayCanPendingLoader size={28} />
          </div>
        )}
        {webglUnavailable && !webglNoticeDismissed && (
          <WebglPausedInlineNotice
            errorMessage={webglErrorMsg}
            title="Live 3D Preview Paused"
            summary="Your device paused live 3D preview to free memory. You can still adjust angles below or try again."
            showRefresh
            testId="profile-3d-editor-webgl-notice"
            onRetry={() => {
              setWebglErrorMsg('');
              setWebglUnavailable(false);
              setWebglNoticeDismissed(false);
              setWebglRetryNonce((n) => n + 1);
            }}
            onDismiss={() => setWebglNoticeDismissed(true)}
          />
        )}
        <div className="profile-3d-editor-drag-hint">
          <XeroIcon emoji="🔄" size={14} /> Drag to choose direction · Yaw {yawDeg}° · Tilt {pitchDeg}°
        </div>
      </div>

      {/* Quick Direction Presets */}
      <div className="profile-3d-editor-presets" role="group" aria-label="Quick 3D viewing directions">
        {DIRECTION_PRESETS.map((preset) => (
          <button
            key={preset.id}
            type="button"
            className={`btn btn-xs ${
              Math.abs(yawDeg - preset.yawDeg) <= 5 && Math.abs(pitchDeg - preset.pitchDeg) <= 5
                ? 'btn-primary'
                : ''
            }`}
            data-testid={`profile-3d-dir-${preset.id}`}
            onClick={() => {
              setYawDeg(preset.yawDeg);
              setPitchDeg(preset.pitchDeg);
            }}
          >
            {preset.label}
          </button>
        ))}
      </div>

      {/* Fine Sliders for Direction, Tilt, and Framing */}
      <div className="profile-3d-editor-sliders">
        <label className="profile-3d-slider-row">
          <span>Direction</span>
          <input
            type="range"
            min={-180}
            max={180}
            step={1}
            value={yawDeg}
            aria-label="3D object direction yaw"
            data-testid="profile-3d-yaw-slider"
            onChange={(e) => setYawDeg(Number(e.target.value))}
          />
          <span className="mono">{yawDeg}°</span>
        </label>
        <label className="profile-3d-slider-row">
          <span>Tilt</span>
          <input
            type="range"
            min={-8}
            max={68}
            step={1}
            value={pitchDeg}
            aria-label="3D object vertical tilt"
            data-testid="profile-3d-pitch-slider"
            onChange={(e) => setPitchDeg(Number(e.target.value))}
          />
          <span className="mono">{pitchDeg}°</span>
        </label>
        <label className="profile-3d-slider-row">
          <span>Framing</span>
          <input
            type="range"
            min={0.65}
            max={1.45}
            step={0.05}
            value={zoomFactor}
            aria-label="3D object framing distance"
            data-testid="profile-3d-zoom-slider"
            onChange={(e) => setZoomFactor(Number(e.target.value))}
          />
          <span className="mono">{Math.round((1 / zoomFactor) * 100)}%</span>
        </label>
      </div>

      {/* Studio Backdrop Swatches */}
      <div className="profile-3d-backdrop-row" role="group" aria-label="Render studio background">
        <span className="profile-3d-backdrop-lbl">Backdrop:</span>
        {STUDIO_BACKDROPS.map((bg) => (
          <button
            key={bg.id}
            type="button"
            className={`profile-3d-backdrop-chip ${backdropId === bg.id ? 'is-active' : ''}`}
            style={{ background: bg.hex, borderColor: backdropId === bg.id ? bg.accent : undefined }}
            onClick={() => setBackdropId(bg.id)}
          >
            {bg.label}
          </button>
        ))}
      </div>

      {renderError && (
        <div className="profile-media-err" role="alert">
          ⚠️ {renderError}
        </div>
      )}

      <div className="profile-3d-editor-footer">
        <button
          type="button"
          className={`btn btn-sm btn-primary${renderingHq ? ' is-spray-pending' : ''}`}
          data-testid="profile-3d-render-apply-btn"
          disabled={renderingHq}
          onClick={handleRenderHighQuality}
        >
          {renderingHq ? (
            <SprayCanPendingLoader size={16} label="Rendering High-Quality Image…" />
          ) : (
            <>
              <XeroIcon emoji="✨" size={16} /> {`Render HD & Use as ${targetLabel}`}
            </>
          )}
        </button>
      </div>
    </div>
  );
}
