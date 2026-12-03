// @ts-check
/**
 * Persists per-tool usage counts and orders the bottom AR tool slide drawer so
 * the user's most frequently used tools stay clustered together in ring-proximity
 * order — putting their top paired tools right on the left and right of center.
 */

export const TOOL_USAGE_STORAGE_KEY = 'sprayland_tool_usage_v1';

const usageListeners = new Set();

function notifyUsageListeners() {
  for (const fn of usageListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Loads saved tool usage counts from localStorage.
 * @returns {Record<string, number>}
 */
export function loadToolUsageCounts() {
  try {
    if (typeof localStorage === 'undefined') return {};
    const raw = localStorage.getItem(TOOL_USAGE_STORAGE_KEY);
    if (!raw) return {};
    const parsed = JSON.parse(raw);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return {};
    /** @type {Record<string, number>} */
    const clean = {};
    for (const [k, v] of Object.entries(parsed)) {
      const n = Number(v);
      if (k && Number.isFinite(n) && n > 0) {
        clean[String(k)] = Math.floor(n);
      }
    }
    return clean;
  } catch {
    return {};
  }
}

/**
 * Increments the usage counter for `toolId` and notifies subscribed drawers.
 * @param {string} toolId
 * @returns {Record<string, number>}
 */
export function recordToolUsage(toolId) {
  const cleanId = String(toolId || '').trim();
  if (!cleanId) return loadToolUsageCounts();
  const counts = loadToolUsageCounts();
  counts[cleanId] = (counts[cleanId] || 0) + 1;
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.setItem(TOOL_USAGE_STORAGE_KEY, JSON.stringify(counts));
    }
  } catch {
    // ignore storage quota errors
  }
  notifyUsageListeners();
  return counts;
}

/**
 * Clears saved tool usage counts (primarily for tests / resets).
 */
export function resetToolUsageCounts() {
  try {
    if (typeof localStorage !== 'undefined') {
      localStorage.removeItem(TOOL_USAGE_STORAGE_KEY);
    }
  } catch {
    // ignore
  }
  notifyUsageListeners();
}

/**
 * Subscribes to tool usage count updates.
 * @param {() => void} listener
 */
export function subscribeToolUsage(listener) {
  usageListeners.add(listener);
  return () => usageListeners.delete(listener);
}

/**
 * Orders a circular carousel tool list so the most frequently used tools sit
 * adjacent to each other in ring-proximity order:
 * - index 0: #1 most used
 * - index 1 (right of #1): #2 most used
 * - index n-1 (left of #1): #3 most used
 * - index 2 (right of #2): #4 most used
 * - index n-2 (left of #3): #5 most used
 * ...and so on around the ring.
 *
 * When no tool in `baseTools` has recorded usage yet, returns `baseTools` in
 * its default curated order (preserving Brush / Pencil / Erase grouping).
 *
 * @template {{ id: string }} T
 * @param {readonly T[]} baseTools
 * @param {Record<string, number>} [usageCounts]
 * @returns {T[]}
 */
export function orderToolsByFrequentPairing(baseTools, usageCounts = {}) {
  const list = Array.isArray(baseTools) ? baseTools.slice() : [];
  const n = list.length;
  if (n <= 2) return list;

  let maxCount = 0;
  for (const item of list) {
    const c = Number(usageCounts?.[item.id] || 0);
    if (Number.isFinite(c) && c > maxCount) {
      maxCount = c;
    }
  }
  if (maxCount <= 0) {
    return list;
  }

  const indexMap = new Map(list.map((item, idx) => [item.id, idx]));
  const ranked = list.slice().sort((a, b) => {
    const ca = Number(usageCounts?.[a.id] || 0);
    const cb = Number(usageCounts?.[b.id] || 0);
    if (cb !== ca) return cb - ca;
    return (indexMap.get(a.id) ?? 0) - (indexMap.get(b.id) ?? 0);
  });

  /** @type {T[]} */
  const ring = new Array(n);
  ring[0] = ranked[0];
  let rightCursor = 1;
  let leftCursor = n - 1;
  for (let i = 1; i < n; i += 1) {
    if (i % 2 === 1) {
      ring[rightCursor] = ranked[i];
      rightCursor += 1;
    } else {
      ring[leftCursor] = ranked[i];
      leftCursor -= 1;
    }
  }
  return ring;
}
