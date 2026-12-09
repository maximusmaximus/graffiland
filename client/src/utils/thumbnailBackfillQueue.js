/**
 * Throttled, sequential, per-session backfill queue that persists freshly rendered 256×256
 * sculpture thumbnails (`data:image/...`) back to R2 via `POST /api/sculptures/:id/thumbnail-preview`
 * so GLB cards load straight from R2 on subsequent profile visits without re-running WebGL.
 */

import { api } from './api.js';

export const DEFAULT_MAX_SESSION_BACKFILLS = 20;
export const DEFAULT_BACKFILL_DELAY_MS = 350;

export function createThumbnailBackfillQueue({
  uploadFn,
  maxPerSession = DEFAULT_MAX_SESSION_BACKFILLS,
  delayMs = DEFAULT_BACKFILL_DELAY_MS
} = {}) {
  const attempted = new Set();
  const pending = [];
  let running = false;
  let halted = false;
  let uploadedCount = 0;

  async function runLoop() {
    if (running) return;
    running = true;
    try {
      while (!halted && pending.length > 0 && uploadedCount < maxPerSession) {
        const job = pending.shift();
        if (!job) break;
        if (typeof uploadFn !== 'function') {
          halted = true;
          break;
        }
        uploadedCount += 1;
        try {
          const res = await uploadFn(job.sculptureId, { previewDataUrl: job.previewDataUrl });
          const savedUrl = String(res?.previewDataUrl || '').trim();
          if (savedUrl && (savedUrl.startsWith('https://') || savedUrl.startsWith('http://') || savedUrl.startsWith('/api/'))) {
            job.onSaved?.(savedUrl, res);
          }
        } catch (err) {
          const status = Number(err?.status || err?.statusCode || 0);
          if (status === 401 || status === 429) {
            halted = true;
            pending.length = 0;
            break;
          }
        }
        if (!halted && pending.length > 0 && uploadedCount < maxPerSession && delayMs > 0) {
          await new Promise((resolve) => setTimeout(resolve, delayMs));
        }
      }
    } finally {
      running = false;
    }
  }

  return {
    enqueue({ sculptureId, previewDataUrl, onSaved } = {}) {
      const id = String(sculptureId || '').trim();
      const dataUrl = String(previewDataUrl || '').trim();
      if (halted || !id || !dataUrl.startsWith('data:image/')) return false;
      if (attempted.has(id) || attempted.size >= maxPerSession) return false;
      attempted.add(id);
      pending.push({ sculptureId: id, previewDataUrl: dataUrl, onSaved });
      void runLoop();
      return true;
    },
    isHalted() {
      return halted;
    },
    getAttemptedCount() {
      return attempted.size;
    },
    reset() {
      attempted.clear();
      pending.length = 0;
      halted = false;
      uploadedCount = 0;
    }
  };
}

const defaultQueue = createThumbnailBackfillQueue({
  uploadFn: (sculptureId, payload) =>
    typeof api?.uploadSculptureThumbnailPreview === 'function'
      ? api.uploadSculptureThumbnailPreview(sculptureId, payload)
      : Promise.resolve(null)
});

export function enqueueSculptureThumbnailBackfill(job) {
  return defaultQueue.enqueue(job);
}
