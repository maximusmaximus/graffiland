// Main-thread interface to the non-reversible binary ORB Web Worker.
// Samples only small transient luminance frames inside an offscreen canvas (never retained or uploaded).

import {
  ORB_DEFAULT_MAX_REPROJ_ERR_PX,
  classifyLightingFromLuminance
} from './orbMatcher.js';

const SAMPLE_W = 160;
const SAMPLE_H = 120;

export class OrbLandmarkTracker {
  constructor() {
    this.worker = null;
    this.pending = new Map();
    this.nextId = 1;
    this.canvas = null;
    this.ctx = null;
  }

  ensureWorker() {
    if (!this.worker && typeof Worker !== 'undefined') {
      this.worker = new Worker(new URL('../workers/orbWorker.js', import.meta.url), {
        type: 'module'
      });
      this.worker.onmessage = (e) => {
        const { id, ...payload } = e.data || {};
        const resolver = this.pending.get(id);
        if (resolver) {
          this.pending.delete(id);
          resolver(payload);
        }
      };
      this.worker.onerror = (err) => {
        for (const [, rejectOrResolve] of this.pending) {
          rejectOrResolve({ ok: false, error: err?.message || 'ORB worker crashed' });
        }
        this.pending.clear();
      };
    }
    return this.worker;
  }

  captureLuminance(videoEl) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth) {
      return null;
    }
    if (!this.canvas) {
      this.canvas = document.createElement('canvas');
      this.canvas.width = SAMPLE_W;
      this.canvas.height = SAMPLE_H;
      this.ctx = this.canvas.getContext('2d', { willReadFrequently: true });
    }
    if (!this.ctx) return null;
    this.ctx.drawImage(videoEl, 0, 0, SAMPLE_W, SAMPLE_H);
    const { data } = this.ctx.getImageData(0, 0, SAMPLE_W, SAMPLE_H);
    const gray = new Uint8Array(SAMPLE_W * SAMPLE_H);
    let lumSum = 0;
    for (let i = 0, p = 0; i < gray.length; i += 1, p += 4) {
      const y = (data[p] * 77 + data[p + 1] * 150 + data[p + 2] * 29) >> 8;
      gray[i] = y;
      lumSum += y;
    }
    const meanLuminance = Math.round((lumSum / gray.length) * 10) / 10;
    return { gray, width: SAMPLE_W, height: SAMPLE_H, meanLuminance };
  }

  postTask(message, transfer = []) {
    const worker = this.ensureWorker();
    if (!worker) {
      return Promise.resolve({ ok: false, error: 'Web Worker unavailable' });
    }
    const id = this.nextId++;
    return new Promise((resolve) => {
      this.pending.set(id, resolve);
      worker.postMessage({ id, ...message }, transfer);
    });
  }

  async extractKeyframeFeatures(
    videoEl,
    { yawDeg = 0, pitchDeg = 0, lightingTag = '', solarRegime = '', headingFrame = '' } = {}
  ) {
    const frame = this.captureLuminance(videoEl);
    if (!frame) return null;
    const res = await this.postTask(
      {
        cmd: 'extract',
        gray: frame.gray,
        width: frame.width,
        height: frame.height,
        yawDeg,
        pitchDeg,
        solarRegime
      },
      [frame.gray.buffer]
    );
    if (!res?.ok || !Array.isArray(res.features)) return null;
    const explicitTag = String(lightingTag || '').trim().toLowerCase();
    const resolvedLightingTag =
      explicitTag === 'daylight' || explicitTag === 'lowlight'
        ? explicitTag
        : res.lightingTag || classifyLightingFromLuminance(frame.meanLuminance, solarRegime);
    const cleanHeadingFrame =
      headingFrame === 'true-north' || headingFrame === 'relative' ? headingFrame : '';
    return {
      yawOffsetDeg: Math.round(yawDeg * 10) / 10,
      pitchDeg: Math.round(pitchDeg * 10) / 10,
      ...(cleanHeadingFrame ? { headingFrame: cleanHeadingFrame } : {}),
      frameWidth: frame.width,
      frameHeight: frame.height,
      lightingTag: resolvedLightingTag,
      meanLuminance: res.meanLuminance ?? frame.meanLuminance,
      ...(res.structural ? { structural: res.structural } : {}),
      features: res.features
    };
  }

  /**
   * Captures a small compressed JPEG calibration diagnostic frame (<= 320px wide) strictly for
   * opted-in recursive spatial diagnostics (stored in private admin-only R2, never inside public ORB packs).
   */
  captureCalibrationSampleJpeg(videoEl, { maxWidth = 320, quality = 0.56 } = {}) {
    if (!videoEl || videoEl.readyState < 2 || !videoEl.videoWidth || !videoEl.videoHeight) {
      return null;
    }
    try {
      const vw = Number(videoEl.videoWidth) || 320;
      const vh = Number(videoEl.videoHeight) || 240;
      const scale = Math.min(1, Math.max(160, Number(maxWidth) || 320) / Math.max(vw, 1));
      const w = Math.max(120, Math.round(vw * scale));
      const h = Math.max(90, Math.round(vh * scale));
      const c = document.createElement('canvas');
      c.width = w;
      c.height = h;
      const ctx = c.getContext('2d');
      if (!ctx) return null;
      ctx.drawImage(videoEl, 0, 0, w, h);
      const imageDataUrl = c.toDataURL('image/jpeg', Math.max(0.35, Math.min(0.75, quality)));
      if (!imageDataUrl || !imageDataUrl.startsWith('data:image/jpeg;base64,')) return null;
      return { imageDataUrl, width: w, height: h };
    } catch {
      return null;
    }
  }

  async matchLiveFrame(
    videoEl,
    anchorPack,
    { maxReprojErr = ORB_DEFAULT_MAX_REPROJ_ERR_PX, yawDeg = 0, pitchDeg = 0 } = {}
  ) {
    const frame = this.captureLuminance(videoEl);
    if (!frame || !anchorPack?.keyframes?.length) return null;
    const res = await this.postTask(
      {
        cmd: 'match',
        gray: frame.gray,
        width: frame.width,
        height: frame.height,
        yawDeg,
        pitchDeg,
        keyframes: anchorPack.keyframes,
        maxReprojErr: Number(maxReprojErr || ORB_DEFAULT_MAX_REPROJ_ERR_PX)
      },
      [frame.gray.buffer]
    );
    if (!res?.ok) return null;
    return {
      descriptorDigest: anchorPack.descriptorDigest,
      inlierCount: res.inlierCount || 0,
      reprojectionErrorPx: res.reprojectionErrorPx || 999,
      poseCorrectionYawRad: res.poseCorrectionYawRad || 0,
      estimatedScale: res.estimatedScale ?? 1,
      estimatedRotationRad: res.estimatedRotationRad ?? 0,
      matchedKeyframeIndex: res.matchedKeyframeIndex ?? -1,
      matchedKeyframeYawOffsetDeg: Number.isFinite(Number(res.matchedKeyframeYawOffsetDeg))
        ? Number(res.matchedKeyframeYawOffsetDeg)
        : null,
      matchedKeyframeHeadingFrame: String(res.matchedKeyframeHeadingFrame || ''),
      matchedLightingSlot: res.matchedLightingSlot || '',
      liveStructural: res.liveStructural || null,
      matchedDescriptors: Array.isArray(res.matchedDescriptors) ? res.matchedDescriptors : []
    };
  }

  dispose() {
    if (this.worker) {
      this.worker.terminate();
      this.worker = null;
    }
    this.pending.clear();
    this.canvas = null;
    this.ctx = null;
  }
}
