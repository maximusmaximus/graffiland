import { LAND_VOLUME_LIMITS } from '../../../shared/constants.mjs';

const RATE_LIMIT_ERROR_CODES = new Set([
  'ABUSE_COOLDOWN',
  'ABUSE_COOLING_BOX',
  'BATCH_PACING',
  'DUPLICATE_CONTENT',
  'RATE_LIMITED'
]);

export const MAX_AUTO_RESUME_COOLDOWN_SEC = 180;
export const AUTO_RESUME_SAFETY_BUFFER_MS = 350;
export const MAX_CONSECUTIVE_AUTO_MINT_RETRIES = 3;

/**
 * Determines whether a rate-limit / anti-spam cooldown should automatically count down
 * and resume minting remaining queued drafts without requiring another user click.
 *
 * Excludes duplicate-content blocks, Level 3 cooling-box/manual mutes, long (>3m) lockouts,
 * empty queues, explicitly paused sessions, and runaway retries on the same draft.
 *
 * @param {any} mintLimitError
 * @param {{
 *   remainingDrafts?: number,
 *   autoResumeDisabled?: boolean,
 *   consecutiveRetries?: number
 * }} [options]
 * @returns {boolean}
 */
export function shouldAutoResumeMintCooldown(
  mintLimitError,
  { remainingDrafts = 0, autoResumeDisabled = false, consecutiveRetries = 0 } = {}
) {
  if (autoResumeDisabled) return false;
  if (!mintLimitError || mintLimitError.kind !== 'rate_limit') return false;
  if (mintLimitError.autoResume === false) return false;
  const code = String(mintLimitError.code || '').trim();
  if (code === 'DUPLICATE_CONTENT' || code === 'ABUSE_COOLING_BOX') return false;
  const retrySec = Number(mintLimitError.retryAfterSec || 0);
  if (!Number.isFinite(retrySec) || retrySec <= 0 || retrySec > MAX_AUTO_RESUME_COOLDOWN_SEC) {
    return false;
  }
  if (Number(remainingDrafts || 0) <= 0) return false;
  if (Number(consecutiveRetries || 0) >= MAX_CONSECUTIVE_AUTO_MINT_RETRIES) return false;
  return true;
}

/**
 * Computes the timer delay (in ms) before auto-resuming a queued mint, adding a small
 * safety buffer past the integer countdown so the server's spacing/cooldown deadline has
 * strictly elapsed and does not incur an unnecessary strike.
 *
 * @param {number} retryAfterSec
 * @param {number} [attemptIndex]
 * @returns {number}
 */
export function computeAutoResumeDelayMs(retryAfterSec, attemptIndex = 0) {
  const sec = Math.max(0, Math.ceil(Number(retryAfterSec || 0)));
  if (sec <= 0) return 0;
  const extraBufferMs =
    attemptIndex <= 0 ? AUTO_RESUME_SAFETY_BUFFER_MS : attemptIndex === 1 ? 800 : 1500;
  return sec * 1000 + extraBufferMs;
}

/**
 * Builds a proactive batch-pacing cooldown payload so multi-land batch mints respect
 * the server's per-action spacing (e.g., 5s) and auto-mint every remaining draft
 * cleanly without triggering 429 anti-spam strikes.
 *
 * @param {{
 *   spacingSec: number,
 *   mintedCount?: number,
 *   totalCount?: number,
 *   mintStatus?: {
 *     usedSlots?: number,
 *     maxSlots?: number,
 *     remainingSlots?: number
 *   } | null,
 *   nowMs?: number
 * }} options
 */
export function createBatchPacingCooldownPayload({
  spacingSec,
  mintedCount = 0,
  totalCount = 1,
  mintStatus = null,
  nowMs = Date.now()
}) {
  const safeSec = Math.max(1, Math.ceil(Number(spacingSec || 0)));
  const safeMinted = Math.max(0, Number(mintedCount || 0));
  const safeTotal = Math.max(safeMinted, Number(totalCount || 1));
  const remainingDrafts = Math.max(0, safeTotal - safeMinted);

  const hasCapacity =
    mintStatus &&
    mintStatus.usedSlots !== undefined &&
    mintStatus.usedSlots !== null &&
    mintStatus.maxSlots !== undefined &&
    mintStatus.maxSlots !== null &&
    Number.isFinite(Number(mintStatus.usedSlots)) &&
    Number.isFinite(Number(mintStatus.maxSlots)) &&
    Number(mintStatus.maxSlots) > 0;
  const usedSlots = hasCapacity ? Math.max(0, Number(mintStatus.usedSlots)) : null;
  const maxSlots = hasCapacity ? Math.max(1, Number(mintStatus.maxSlots)) : null;
  const remainingSlots = hasCapacity
    ? Math.max(
        0,
        Number.isFinite(Number(mintStatus.remainingSlots))
          ? Number(mintStatus.remainingSlots)
          : maxSlots - usedSlots
      )
    : null;

  return {
    kind: 'rate_limit',
    code: 'BATCH_PACING',
    autoResume: true,
    message: `Please wait ${formatRetryCountdown(safeSec)} between new Land creation actions.`,
    retryAfterSec: safeSec,
    receivedAtMs: Number(nowMs || Date.now()),
    cooldownLevel: 0,
    scope: 'land_create',
    reason: 'Auto-pacing batch mint to respect anti-spam spacing',
    usedSlots,
    maxSlots,
    remainingSlots,
    mintedCount: safeMinted,
    totalCount: safeTotal,
    remainingDrafts
  };
}

/**
 * Formats a retry countdown in seconds into a concise human-readable duration
 * (e.g., "45s", "8m 12s", "2h 15m", "0s").
 * @param {number} seconds
 * @returns {string}
 */
export function formatRetryCountdown(seconds) {
  const s = Math.max(0, Math.ceil(Number(seconds || 0)));
  if (s === 0) return '0s';
  if (s < 60) return `${s}s`;
  const mins = Math.floor(s / 60);
  const remS = s % 60;
  if (mins < 60) return remS > 0 ? `${mins}m ${remS}s` : `${mins}m`;
  const hrs = Math.floor(mins / 60);
  const remM = mins % 60;
  return remM > 0 ? `${hrs}h ${remM}m` : `${hrs}h`;
}

/**
 * Classifies errors returned by POST /api/lands/claim so temporary rate-limit /
 * anti-spam cooldown 429s are never misreported as hitting the 21 free Desktop
 * starter land limit.
 *
 * @param {any} err
 * @param {{
 *   mintedCount?: number,
 *   totalCount?: number,
 *   mintStatus?: {
 *     usedSlots?: number,
 *     forfeitedSlots?: number,
 *     maxSlots?: number,
 *     remainingSlots?: number,
 *     unbuiltParcels?: any[]
 *   } | null,
 *   nowMs?: number
 * }} [options]
 */
export function classifyLandClaimError(
  err,
  { mintedCount = 0, totalCount = 1, mintStatus = null, nowMs = Date.now() } = {}
) {
  const data = err?.data && typeof err.data === 'object' ? err.data : {};
  const code = String(data.code || '').trim();
  const status = Number(err?.status || 0);
  const message = String(err?.message || data.error || 'Could not mint land parcel.').trim();
  const retryAfterSec = Math.max(
    0,
    Math.ceil(Number(data.retryAfterSec ?? err?.retryAfterSec ?? 0) || 0)
  );
  const safeMinted = Math.max(0, Number(mintedCount || 0));
  const safeTotal = Math.max(safeMinted, Number(totalCount || 1));
  const remainingDrafts = Math.max(0, safeTotal - safeMinted);

  const hasExplicitStarterCounts =
    data.usedSlots !== undefined &&
    data.usedSlots !== null &&
    data.maxSlots !== undefined &&
    data.maxSlots !== null &&
    Number.isFinite(Number(data.usedSlots)) &&
    Number.isFinite(Number(data.maxSlots)) &&
    Number(data.maxSlots) > 0;

  const isStarterLimit =
    code === 'STARTER_FREE_LAND_LIMIT_REACHED' ||
    (!code && !RATE_LIMIT_ERROR_CODES.has(code) && hasExplicitStarterCounts);

  if (isStarterLimit) {
    const maxSlots = Math.max(
      1,
      Number(data.maxSlots ?? mintStatus?.maxSlots ?? LAND_VOLUME_LIMITS.starterFreeHumanClaims)
    );
    const unbuiltParcels = Array.isArray(data.unbuiltParcels)
      ? data.unbuiltParcels
      : Array.isArray(mintStatus?.unbuiltParcels)
      ? mintStatus.unbuiltParcels
      : [];
    const forfeitedSlots = Math.max(
      0,
      Number(data.forfeitedSlots ?? mintStatus?.forfeitedSlots ?? 0) || 0
    );
    const fallbackUsed =
      unbuiltParcels.length + forfeitedSlots > 0
        ? unbuiltParcels.length + forfeitedSlots
        : Number.isFinite(Number(mintStatus?.usedSlots))
        ? Number(mintStatus.usedSlots)
        : maxSlots;
    const usedSlots = Math.max(
      0,
      Number.isFinite(Number(data.usedSlots)) ? Number(data.usedSlots) : fallbackUsed
    );
    const remainingSlots = Math.max(
      0,
      Number.isFinite(Number(data.remainingSlots))
        ? Number(data.remainingSlots)
        : maxSlots - usedSlots
    );
    return {
      kind: 'starter_limit',
      code: code || 'STARTER_FREE_LAND_LIMIT_REACHED',
      message,
      usedSlots,
      forfeitedSlots,
      maxSlots,
      remainingSlots,
      unbuiltParcels,
      mintedCount: safeMinted,
      totalCount: safeTotal,
      remainingDrafts
    };
  }

  if (status === 429 || RATE_LIMIT_ERROR_CODES.has(code)) {
    const hasCapacity =
      mintStatus &&
      mintStatus.usedSlots !== undefined &&
      mintStatus.usedSlots !== null &&
      mintStatus.maxSlots !== undefined &&
      mintStatus.maxSlots !== null &&
      Number.isFinite(Number(mintStatus.usedSlots)) &&
      Number.isFinite(Number(mintStatus.maxSlots)) &&
      Number(mintStatus.maxSlots) > 0;
    const usedSlots = hasCapacity ? Math.max(0, Number(mintStatus.usedSlots)) : null;
    const maxSlots = hasCapacity ? Math.max(1, Number(mintStatus.maxSlots)) : null;
    const remainingSlots = hasCapacity
      ? Math.max(
          0,
          Number.isFinite(Number(mintStatus.remainingSlots))
            ? Number(mintStatus.remainingSlots)
            : maxSlots - usedSlots
        )
      : null;

    return {
      kind: 'rate_limit',
      code: code || 'RATE_LIMITED',
      message,
      retryAfterSec,
      receivedAtMs: Number(nowMs || Date.now()),
      cooldownLevel: Number(data.cooldownLevel ?? err?.cooldownLevel ?? 0) || 0,
      scope: String(data.scope || err?.scope || 'land_create'),
      reason: String(data.reason || ''),
      usedSlots,
      maxSlots,
      remainingSlots,
      mintedCount: safeMinted,
      totalCount: safeTotal,
      remainingDrafts
    };
  }

  return {
    kind: 'generic',
    code,
    message,
    mintedCount: safeMinted,
    totalCount: safeTotal,
    remainingDrafts
  };
}
