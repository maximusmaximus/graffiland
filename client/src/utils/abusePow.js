// @ts-check
/**
 * Client-side SHA-256 micro Proof-of-Work solver (for Level 2+ step-up slowdown)
 * + live per-scope cooldown countdown store & React hook.
 */

import { useEffect, useState } from 'react';
import { countLeadingZeroBits, formatCooldownDuration } from '../../../shared/abuseGuard.mjs';

const cooldownMap = new Map(); // scope -> { expiresAtMs, reason, level }
const cooldownListeners = new Set();
const noticeListeners = new Set();

function notifyCooldownListeners() {
  for (const fn of cooldownListeners) {
    try {
      fn();
    } catch {
      // ignore listener errors
    }
  }
}

/**
 * Records a server-issued cooldown deadline for a scope (and 'global' fallback).
 * @param {{ scope?: string, retryAfterSec?: number, reason?: string, cooldownLevel?: number }} info
 */
export function recordActionCooldown({
  scope = 'global',
  retryAfterSec = 0,
  reason = '',
  cooldownLevel = 1
} = {}) {
  const sec = Math.max(0, Math.ceil(Number(retryAfterSec || 0)));
  if (sec <= 0) return;
  const expiresAtMs = Date.now() + sec * 1000;
  const cleanScope = String(scope || 'global');
  const entry = { expiresAtMs, reason: String(reason || ''), level: Number(cooldownLevel || 1) };
  cooldownMap.set(cleanScope, entry);
  cooldownMap.set('global', entry);
  notifyCooldownListeners();
}

/**
 * Returns remaining cooldown seconds + metadata for `scope`.
 * @param {string} [scope='global']
 */
export function getActionCooldown(scope = 'global') {
  const entry = cooldownMap.get(String(scope || 'global'));
  if (!entry) return { active: false, remainingSec: 0, reason: '', level: 0 };
  const remainingSec = Math.max(0, Math.ceil((entry.expiresAtMs - Date.now()) / 1000));
  if (remainingSec <= 0) {
    cooldownMap.delete(String(scope || 'global'));
    return { active: false, remainingSec: 0, reason: '', level: 0 };
  }
  return {
    active: true,
    remainingSec,
    formatted: formatCooldownDuration(remainingSec),
    reason: entry.reason,
    level: entry.level
  };
}

export function clearAllActionCooldowns() {
  cooldownMap.clear();
  notifyCooldownListeners();
}

export function subscribeActionCooldowns(listener) {
  cooldownListeners.add(listener);
  return () => cooldownListeners.delete(listener);
}

/**
 * Emits a lightweight UI security notice (e.g., PoW solving progress or cooldown countdown).
 * @param {{ kind: 'pow_start' | 'pow_done' | 'cooldown', message: string, retryAfterSec?: number, scope?: string }} notice
 */
export function emitSecurityNotice(notice) {
  for (const fn of noticeListeners) {
    try {
      fn(notice);
    } catch {
      // ignore
    }
  }
}

export function subscribeSecurityNotices(listener) {
  noticeListeners.add(listener);
  return () => noticeListeners.delete(listener);
}

/**
 * React hook returning live ticking cooldown state for a specific write scope (e.g. 'publish', 'chat_message', 'land_settings').
 * @param {string} scope
 */
export function useActionCooldown(scope = 'global') {
  const [state, setState] = useState(() => getActionCooldown(scope));

  useEffect(() => {
    let interval = null;
    const stopTimer = () => {
      if (interval !== null) {
        clearInterval(interval);
        interval = null;
      }
    };
    const ensureTimer = (active) => {
      if (active && interval === null) {
        interval = setInterval(() => {
          const next = getActionCooldown(scope);
          setState((prev) =>
            prev.remainingSec === next.remainingSec && prev.active === next.active ? prev : next
          );
          if (!next.active) stopTimer();
        }, 500);
        if (typeof interval?.unref === 'function') interval.unref();
      } else if (!active) {
        stopTimer();
      }
    };
    const sync = () => {
      const next = getActionCooldown(scope);
      setState((prev) =>
        prev.remainingSec === next.remainingSec && prev.active === next.active ? prev : next
      );
      ensureTimer(next.active);
    };
    sync();
    const unsub = subscribeActionCooldowns(sync);
    return () => {
      unsub();
      stopTimer();
    };
  }, [scope]);

  return state;
}

/**
 * Solves a server-signed SHA-256 micro-PoW challenge cooperatively in the browser (or Node)
 * without freezing the UI thread.
 *
 * @param {{ token: string, difficultyBits?: number, challengeId?: string }} challenge
 * @param {{ onProgress?: (info: { attempts: number, elapsedMs: number }) => void, maxAttempts?: number }} [opts]
 * @returns {Promise<{ token: string, nonce: string, attempts: number, elapsedMs: number }>}
 */
export async function solveAbusePowChallenge(
  challenge,
  { onProgress = null, maxAttempts = 2_000_000 } = {}
) {
  const token = String(challenge?.token || '');
  const difficultyBits = Math.max(8, Math.min(22, Number(challenge?.difficultyBits || 16)));
  if (!token) throw new Error('Invalid security challenge token.');

  const encoder = new TextEncoder();
  const startedAt = Date.now();
  const batchSize = 32;
  let nonce = 0;

  while (nonce < maxAttempts) {
    const jobs = [];
    const batchStart = nonce;
    for (let i = 0; i < batchSize && nonce < maxAttempts; i += 1, nonce += 1) {
      const nStr = String(nonce);
      jobs.push(
        globalThis.crypto.subtle
          .digest('SHA-256', encoder.encode(`${token}:${nStr}`))
          .then((buf) => ({ nonce: nStr, zeroBits: countLeadingZeroBits(new Uint8Array(buf)) }))
      );
    }
    const results = await Promise.all(jobs);
    for (const r of results) {
      if (r.zeroBits >= difficultyBits) {
        return {
          token,
          nonce: r.nonce,
          attempts: batchStart + Number(r.nonce) - batchStart + 1,
          elapsedMs: Date.now() - startedAt
        };
      }
    }
    if (nonce % 512 === 0) {
      if (typeof onProgress === 'function') {
        onProgress({ attempts: nonce, elapsedMs: Date.now() - startedAt });
      }
      // Yield to browser paint loop so animations & countdowns stay responsive
      await new Promise((resolve) => setTimeout(resolve, 0));
    }
  }

  throw new Error('Security check timed out; please retry.');
}
