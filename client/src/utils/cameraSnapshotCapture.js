/**
 * Captures a clean, high-quality composite image of the live AR camera feed + rendered 3D
 * Land & Model objects WITHOUT any DOM labels, HUD chrome, buttons, reticles, or editor gizmos.
 *
 * Returns BOTH:
 *  - `imageDataUrl`: full-resolution high-quality snapshot (up to 1600px max edge)
 *  - `thumbDataUrl`: crisp compact thumbnail (up to 240px max edge) for fast Profile Scrub Bar display
 */
export function captureCleanArCameraSnapshot({
  videoEl = null,
  renderer = null,
  scene = null,
  camera = null,
  hiddenObjects = [],
  maxEdge = 1600,
  thumbMaxEdge = 240,
  jpegQuality = 0.92
} = {}) {
  if (typeof document === 'undefined') return null;

  const glCanvas = renderer?.domElement || null;
  const hasVideo = Boolean(
    videoEl &&
      videoEl.readyState >= 2 &&
      Number(videoEl.videoWidth) > 0 &&
      Number(videoEl.videoHeight) > 0
  );

  // Determine natural viewport-matched output dimensions
  const viewW =
    Number(glCanvas?.clientWidth) ||
    (typeof window !== 'undefined' ? window.innerWidth : 0) ||
    Number(videoEl?.videoWidth) ||
    1080;
  const viewH =
    Number(glCanvas?.clientHeight) ||
    (typeof window !== 'undefined' ? window.innerHeight : 0) ||
    Number(videoEl?.videoHeight) ||
    1920;

  const dpr = typeof window !== 'undefined' ? Math.min(window.devicePixelRatio || 2, 2.5) : 2;
  const rawW = Math.max(360, Math.round(viewW * dpr));
  const rawH = Math.max(360, Math.round(viewH * dpr));
  const scale = Math.min(1, maxEdge / Math.max(rawW, rawH));
  const outW = Math.max(320, Math.round(rawW * scale));
  const outH = Math.max(320, Math.round(rawH * scale));

  const outCanvas = document.createElement('canvas');
  outCanvas.width = outW;
  outCanvas.height = outH;
  const ctx = outCanvas.getContext('2d');
  if (!ctx) return null;

  // 1. Draw live camera background (exact object-fit: cover crop matching mobile viewport)
  if (hasVideo) {
    const vidW = videoEl.videoWidth;
    const vidH = videoEl.videoHeight;
    const vidAspect = vidW / Math.max(1, vidH);
    const outAspect = outW / Math.max(1, outH);

    let sx = 0;
    let sy = 0;
    let sw = vidW;
    let sh = vidH;
    if (vidAspect > outAspect) {
      sw = vidH * outAspect;
      sx = (vidW - sw) * 0.5;
    } else {
      sh = vidW / outAspect;
      sy = (vidH - sh) * 0.5;
    }
    try {
      ctx.drawImage(videoEl, sx, sy, sw, sh, 0, 0, outW, outH);
    } catch {
      drawFallbackAtmosphere(ctx, outW, outH);
    }
  } else {
    drawFallbackAtmosphere(ctx, outW, outH);
  }

  // 2. Render clean Three.js 3D scene (ONLY lands & models; hide all cursors/grids/gizmos!)
  if (renderer && scene && camera && glCanvas) {
    const prevVisibility = [];
    for (const obj of hiddenObjects || []) {
      if (obj && typeof obj.visible === 'boolean') {
        prevVisibility.push([obj, obj.visible]);
        obj.visible = false;
      }
    }
    try {
      renderer.render(scene, camera);
      if (glCanvas.width > 0 && glCanvas.height > 0) {
        ctx.drawImage(glCanvas, 0, 0, glCanvas.width, glCanvas.height, 0, 0, outW, outH);
      }
    } catch {
      // Keep camera frame if WebGL readback fails
    } finally {
      for (const [obj, wasVis] of prevVisibility) {
        obj.visible = wasVis;
      }
      try {
        renderer.render(scene, camera);
      } catch {
        // non-fatal
      }
    }
  }

  let imageDataUrl = '';
  try {
    imageDataUrl = outCanvas.toDataURL('image/jpeg', jpegQuality);
    if (!imageDataUrl || imageDataUrl === 'data:,') {
      imageDataUrl = outCanvas.toDataURL('image/png');
    }
  } catch {
    return null;
  }

  // Generate compact thumbnail for fast scrub-bar icon rendering
  let thumbDataUrl = imageDataUrl;
  try {
    const thumbScale = Math.min(1, thumbMaxEdge / Math.max(outW, outH));
    const tw = Math.max(72, Math.round(outW * thumbScale));
    const th = Math.max(72, Math.round(outH * thumbScale));
    const thumbCanvas = document.createElement('canvas');
    thumbCanvas.width = tw;
    thumbCanvas.height = th;
    const tctx = thumbCanvas.getContext('2d');
    if (tctx) {
      tctx.drawImage(outCanvas, 0, 0, tw, th);
      const encoded = thumbCanvas.toDataURL('image/jpeg', 0.82);
      if (encoded && encoded !== 'data:,') {
        thumbDataUrl = encoded;
      }
    }
  } catch {
    // fallback to full image
  }

  return {
    imageDataUrl,
    thumbDataUrl,
    width: outW,
    height: outH
  };
}

function drawFallbackAtmosphere(ctx, w, h) {
  const grad = ctx.createLinearGradient(0, 0, w * 0.4, h);
  grad.addColorStop(0, '#091326');
  grad.addColorStop(0.55, '#102242');
  grad.addColorStop(1, '#070d1b');
  ctx.fillStyle = grad;
  ctx.fillRect(0, 0, w, h);
}
