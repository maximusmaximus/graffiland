import {
  emitSecurityNotice,
  recordActionCooldown,
  solveAbusePowChallenge
} from './abusePow.js';

const TOKEN_KEY = 'graffiland_jwt';
// @ts-expect-error Vite statically replaces literal import.meta.env.VITE_API_BASE during builds
const VITE_API_BASE_VALUE = typeof import.meta !== 'undefined' && import.meta.env ? import.meta.env.VITE_API_BASE : '';
export const API_BASE = String(VITE_API_BASE_VALUE || '').replace(/\/$/, '');

export function resolveApiUrl(pathOrUrl) {
  if (!pathOrUrl) return '';
  if (/^https?:\/\//i.test(pathOrUrl)) return pathOrUrl;
  return `${API_BASE}${pathOrUrl}`;
}

export function getStoredToken() {
  return localStorage.getItem(TOKEN_KEY) || '';
}

export function setStoredToken(token) {
  if (token) localStorage.setItem(TOKEN_KEY, token);
  else localStorage.removeItem(TOKEN_KEY);
}

export const FRIENDLY_RETRY_SHORTLY_NOTICE =
  'Please try again shortly (about 30 seconds). We’ll notify you when it’s ready.';

export const FRIENDLY_DB_BUSY_FALLBACK_NOTICE =
  'Syncing recent updates — refreshing automatically…';

export const FRIENDLY_SESSION_EXPIRED_NOTICE =
  'Your session expired — please sign in again to continue.';

const DEFAULT_DB_BUSY_RETRY_DELAYS_MS = [1500, 2500, 3500, 4500];
let dbBusyRetryDelaysMs = DEFAULT_DB_BUSY_RETRY_DELAYS_MS;

export function configureDbBusyRetryDelaysForTest(delays = null) {
  dbBusyRetryDelaysMs = Array.isArray(delays) ? delays : DEFAULT_DB_BUSY_RETRY_DELAYS_MS;
}

export function isDatabaseBusyTechnicalMessage(rawMessage = '') {
  const msg = String(rawMessage || '').trim();
  if (!msg) return false;
  return /\b(database|d1_error|d1 db is overloaded|sqlite_busy|sqlite_locked|briefly busy|please tap retry|processing recent 3d placements)\b/i.test(
    msg
  );
}

export function isTransientDbBusyResponse(status = 0, data = null) {
  const code = String(data?.code || '').trim().toUpperCase();
  if (code === 'DB_BUSY') return true;
  if (Number(status) !== 503) return false;
  const errMsg = String(data?.error || '').trim();
  if (/misconfigured|not_configured/i.test(errMsg) || code === 'NOT_CONFIGURED') return false;
  if (isBlockchainOrBusyTechnicalError(errMsg, status, code)) return false;
  if (data?.retryable === true) return true;
  if (isDatabaseBusyTechnicalMessage(errMsg)) return true;
  return false;
}

function waitWithAbort(ms, signal = null) {
  const delayMs = Math.max(0, Number(ms || 0));
  if (delayMs <= 0) return Promise.resolve();
  return /** @type {Promise<void>} */ (
    new Promise((resolve, reject) => {
      if (signal?.aborted) {
        const abortErr = new Error('Request aborted');
        abortErr.name = 'AbortError';
        reject(abortErr);
        return;
      }
      const timer = setTimeout(() => {
        if (signal && onAbort) signal.removeEventListener('abort', onAbort);
        resolve();
      }, delayMs);
      const onAbort = () => {
        clearTimeout(timer);
        const abortErr = new Error('Request aborted');
        abortErr.name = 'AbortError';
        reject(abortErr);
      };
      if (signal) {
        signal.addEventListener('abort', onAbort, { once: true });
      }
    })
  );
}

export function isAuthRequiredError(errOrMessage, statusOverride = 0, codeOverride = '') {
  const isObj = Boolean(errOrMessage && typeof errOrMessage === 'object');
  const status = Number(statusOverride || (isObj ? errOrMessage.status || errOrMessage.statusCode : 0) || 0);
  const code = String(
    codeOverride || (isObj ? errOrMessage.data?.code || errOrMessage.code : '') || ''
  )
    .trim()
    .toLowerCase();
  const msg = String(isObj ? errOrMessage.message || errOrMessage.error || '' : errOrMessage || '').trim();
  if (code === 'db_busy') return false;
  if (status === 401) return true;
  if (code === 'signed_out' || code === 'login_required' || code === 'session_expired') return true;
  if (
    /^(google\s+sign[\s-]?in\s+required\.?|sign[\s-]?in\s+required\.?|unauthorized\.?)$/i.test(msg) ||
    /\b(google sign[\s-]?in required|your session expired|session expired|invalid or expired token)\b/i.test(
      msg
    )
  ) {
    return true;
  }
  return false;
}

export function isBlockchainOrBusyTechnicalError(rawMessage = '', status = 0, code = '') {
  const codeLower = String(code || '').trim().toLowerCase();
  if (codeLower === 'rpc_rate_limited' || codeLower === 'rpc_unavailable') {
    return true;
  }
  const msg = String(rawMessage || '').trim();
  const lower = msg.toLowerCase();
  if (
    lower.includes('robinhood chain') ||
    lower.includes('blockchain') ||
    /\brpc\b/.test(lower) ||
    lower.includes('jsonrpc') ||
    lower.includes('json-rpc') ||
    lower.includes('testnet') ||
    lower.includes('mainnet') ||
    lower.includes('code=server_error') ||
    lower.includes('code=network_error') ||
    lower.includes('code=timeout') ||
    lower.includes('code=call_exception') ||
    lower.includes('code=replacement_underpriced') ||
    lower.includes('code=nonce_expired') ||
    lower.includes('code=insufficient_funds') ||
    lower.includes('execution reverted') ||
    lower.includes('transaction reverted') ||
    lower.includes('replacement transaction underpriced') ||
    lower.includes('nonce too low') ||
    lower.includes('insufficient funds for gas') ||
    lower.includes('gas required exceeds') ||
    lower.includes('relayer') ||
    lower.includes('ethers') ||
    lower.includes('"responsebody"') ||
    (lower.includes('429') &&
      (lower.includes('rate limit') ||
        lower.includes('too many requests') ||
        lower.includes('exceeded maximum retry limit')))
  ) {
    return true;
  }
  if (status === 503 && lower.includes('try again shortly')) {
    return true;
  }
  return false;
}

export function isTemporaryRetryableError(err) {
  if (!err) return false;
  if (err?.isTemporaryRetryable) return true;
  const status = Number(err?.status || err?.statusCode || 0);
  const code = String(err?.data?.code || err?.code || '').trim().toLowerCase();
  const msg = String(err?.message || err || '');
  if (code === 'publish_in_progress' || code === 'db_busy') return true;
  if (isBlockchainOrBusyTechnicalError(msg, status, code)) return true;
  if (status === 503 || status === 502 || status === 504) return true;
  if (
    /try again shortly|about 30 seconds|temporarily unavailable|already in progress|failed to fetch|load failed|networkerror|network request failed/i.test(
      msg
    )
  ) {
    return true;
  }
  return false;
}

export function sanitizeApiErrorMessage(rawMessage, status = 0, code = '') {
  const codeLower = String(code || '').trim().toLowerCase();
  const msg = String(rawMessage || '').trim();
  if (isBlockchainOrBusyTechnicalError(msg, status, code)) {
    return FRIENDLY_RETRY_SHORTLY_NOTICE;
  }
  if (codeLower === 'db_busy' || isDatabaseBusyTechnicalMessage(msg)) {
    return FRIENDLY_DB_BUSY_FALLBACK_NOTICE;
  }
  if (!msg) {
    return status === 503 || status === 502 || status === 504
      ? FRIENDLY_DB_BUSY_FALLBACK_NOTICE
      : `Request failed (${status || 'error'})`;
  }
  return msg.length > 260 ? `${msg.slice(0, 257)}…` : msg;
}

/**
 * @param {string} url
 * @param {Record<string, any>} [options]
 * @param {boolean} [_powAttempted]
 * @param {number} [_busyAttempt]
 */
async function request(url, options = {}, _powAttempted = false, _busyAttempt = 0) {
  const { disableBusyAutoRetry = false, ...fetchOpts } = /** @type {Record<string, any>} */ (
    options || {}
  );
  const token = getStoredToken();
  const headers = {
    ...(fetchOpts.body ? { 'Content-Type': 'application/json' } : {}),
    ...(token ? { Authorization: `Bearer ${token}` } : {}),
    ...(fetchOpts.headers || {})
  };
  const res = await fetch(resolveApiUrl(url), { cache: 'no-store', ...fetchOpts, headers });
  const data = await res.json().catch(() => ({}));

  // Silent automatic retry on transient D1 / database busy responses (HTTP 503 DB_BUSY):
  // keep the pending Promise active so the caller's spray-can loader animation stays visible
  // without flashing any error banner or toast notification.
  if (
    !res.ok &&
    !disableBusyAutoRetry &&
    isTransientDbBusyResponse(res.status, data) &&
    _busyAttempt < dbBusyRetryDelaysMs.length
  ) {
    const baseWaitMs = Number(dbBusyRetryDelaysMs[_busyAttempt] ?? 2500);
    const headerRetrySec = Number(res.headers?.get?.('Retry-After') || 0);
    const waitMs =
      dbBusyRetryDelaysMs === DEFAULT_DB_BUSY_RETRY_DELAYS_MS &&
      Number.isFinite(headerRetrySec) &&
      headerRetrySec >= 1 &&
      headerRetrySec <= 8
        ? Math.round(headerRetrySec * 1000)
        : baseWaitMs;
    await waitWithAbort(waitMs, fetchOpts.signal || null);
    return request(url, options, _powAttempted, _busyAttempt + 1);
  }

  // Layer 3 Level 2+: Transparent client-side SHA-256 micro-PoW step-up on HTTP 428
  if (
    res.status === 428 &&
    !_powAttempted &&
    data?.code === 'POW_REQUIRED' &&
    data?.powChallenge?.token
  ) {
    emitSecurityNotice({
      kind: 'pow_start',
      message: '🛡️ Completing quick security check…',
      scope: data.scope || 'global'
    });
    try {
      const solved = await solveAbusePowChallenge(data.powChallenge);
      emitSecurityNotice({
        kind: 'pow_done',
        message: 'Security check verified.',
        scope: data.scope || 'global'
      });
      return request(
        url,
        {
          ...options,
          headers: {
            ...(fetchOpts.headers || {}),
            'X-Abuse-Pow-Token': solved.token,
            'X-Abuse-Pow-Nonce': solved.nonce
          }
        },
        true,
        _busyAttempt
      );
    } catch (powErr) {
      emitSecurityNotice({
        kind: 'pow_done',
        message: '',
        scope: data.scope || 'global'
      });
      throw powErr;
    }
  }

  if (!res.ok) {
    const headerRetry = Number(res.headers?.get?.('Retry-After') || 0);
    const retryAfterSec =
      res.status === 429
        ? Math.max(0, Math.ceil(Number(data?.retryAfterSec || headerRetry || 0)))
        : Math.max(0, Math.ceil(Number(data?.retryAfterSec || 0)));
    const sanitizedMsg = sanitizeApiErrorMessage(data.error, res.status, data?.code);
    const isTempRetryable =
      isBlockchainOrBusyTechnicalError(data.error, res.status, data?.code) ||
      res.status === 503 ||
      res.status === 502 ||
      res.status === 504;
    // DUPLICATE_CONTENT is strictly per-payload (editing title/description/content works immediately),
    // so never lock the entire action scope button with a global/scope cooldown timer.
    const isPerPayloadDuplicate = String(data?.code || '').trim().toUpperCase() === 'DUPLICATE_CONTENT';
    if (res.status === 429 && retryAfterSec > 0 && !isPerPayloadDuplicate) {
      recordActionCooldown({
        scope: data?.scope || 'global',
        retryAfterSec,
        reason: data?.reason || sanitizedMsg || '',
        cooldownLevel: Number(data?.cooldownLevel || 1)
      });
      emitSecurityNotice({
        kind: 'cooldown',
        message: sanitizedMsg,
        retryAfterSec,
        scope: data?.scope || 'global'
      });
    }
    /** @type {any} */
    const err = new Error(sanitizedMsg);
    err.status = res.status;
    err.data = data;
    err.isTemporaryRetryable = isTempRetryable;
    if (retryAfterSec > 0 || isTempRetryable) {
      err.retryAfterSec = retryAfterSec > 0 ? retryAfterSec : 30;
      err.cooldownLevel = Number(data?.cooldownLevel || 1);
      err.scope = data?.scope || '';
    }
    throw err;
  }
  return data;
}

export const api = {
  getConfig: () => request('/api/config'),
  loginWithGoogle: (payload) =>
    request('/api/auth/google', { method: 'POST', body: JSON.stringify(payload) }),
  me: () => request('/api/auth/me'),
  checkUsername: (username) =>
    request(`/api/profile/check-username?username=${encodeURIComponent(String(username || ''))}`),
  getMyProfile: () => request('/api/profile/me'),
  updateProfile: (payload) =>
    request('/api/profile', { method: 'PATCH', body: JSON.stringify(payload) }),
  recordTriedFeatures: (featureIds, source = 'whats_new') =>
    request('/api/profile/tried-features', {
      method: 'POST',
      body: JSON.stringify({
        featureIds: Array.isArray(featureIds) ? featureIds : featureIds ? [featureIds] : [],
        source
      })
    }),
  getShareHistory: () => request('/api/profile/share-history'),
  syncShareHistory: ({ item = null, items = [] } = {}) =>
    request('/api/profile/share-history', {
      method: 'POST',
      body: JSON.stringify({
        ...(item ? { item } : {}),
        ...(Array.isArray(items) && items.length ? { items } : {})
      })
    }),
  deleteShareHistory: (id = '') =>
    request(
      id
        ? `/api/profile/share-history?id=${encodeURIComponent(String(id))}`
        : '/api/profile/share-history',
      { method: 'DELETE' }
    ),
  getPublicProfile: (handle) =>
    request(`/api/profiles/${encodeURIComponent(String(handle || ''))}`),
  getStarredLands: () => request('/api/profile/starred-lands'),
  getPublicStarredLands: (handle) =>
    request(`/api/profiles/${encodeURIComponent(String(handle || ''))}/starred-lands`),
  starLand: (parcelId, { note = undefined, source = 'ui' } = {}) =>
    request(`/api/lands/${encodeURIComponent(String(parcelId || ''))}/star`, {
      method: 'POST',
      body: JSON.stringify({
        ...(note !== undefined ? { note } : {}),
        source
      })
    }),
  updateStarredLand: (parcelId, note = '') =>
    request(`/api/lands/${encodeURIComponent(String(parcelId || ''))}/star`, {
      method: 'PATCH',
      body: JSON.stringify({ note })
    }),
  unstarLand: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(String(parcelId || ''))}/star`, {
      method: 'DELETE'
    }),
  replaceStarredLands: (items = [], { source = 'ui' } = {}) =>
    request('/api/profile/starred-lands', {
      method: 'PUT',
      body: JSON.stringify({ items, source })
    }),
  setPayoutAddress: (address, proof = {}) =>
    request('/api/wallet/payout', {
      method: 'POST',
      body: JSON.stringify({ address, ...proof })
    }),
  getWalletExportChallenge: () =>
    request('/api/wallet/export/challenge', { method: 'POST' }),
  exportWalletKey: (payload) =>
    request('/api/wallet/export', { method: 'POST', body: JSON.stringify(payload) }),
  listSculptures: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.lat !== undefined && params.lng !== undefined) {
      qs.set('lat', String(params.lat));
      qs.set('lng', String(params.lng));
    }
    if (params.radiusMeters !== undefined) qs.set('radiusMeters', String(params.radiusMeters));
    if (params.bbox) {
      if (typeof params.bbox === 'string') {
        qs.set('bbox', params.bbox);
      } else if (
        Number.isFinite(Number(params.bbox.west)) &&
        Number.isFinite(Number(params.bbox.south)) &&
        Number.isFinite(Number(params.bbox.east)) &&
        Number.isFinite(Number(params.bbox.north))
      ) {
        qs.set(
          'bbox',
          `${Number(params.bbox.west).toFixed(6)},${Number(params.bbox.south).toFixed(6)},${Number(params.bbox.east).toFixed(6)},${Number(params.bbox.north).toFixed(6)}`
        );
      }
    }
    if (params.limit !== undefined && Number.isFinite(Number(params.limit))) {
      qs.set('limit', String(Math.max(1, Math.floor(Number(params.limit)))));
    }
    if (params.offset !== undefined && Number.isFinite(Number(params.offset))) {
      qs.set('offset', String(Math.max(0, Math.floor(Number(params.offset)))));
    }
    if (params.parcel) qs.set('parcel', params.parcel);
    if (params.includeVoxels !== undefined) {
      qs.set('includeVoxels', params.includeVoxels ? '1' : '0');
    }
    if (params.compact !== undefined) {
      qs.set('compact', params.compact ? '1' : '0');
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/sculptures${suffix}`);
  },
  getSculpture: (id) => request(`/api/sculptures/${encodeURIComponent(id)}`),
  transferSculpture: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/transfer`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  syncSculptureOwnership: (id) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/sync-ownership`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  getContractMetadata: () => request('/api/contract/metadata.json'),
  listParcels: () => request('/api/parcels'),
  listActivity: (limit = 25) =>
    request(`/api/activity?limit=${encodeURIComponent(Math.max(1, Math.min(40, Number(limit) || 25)))}`),
  publishSculpture: (payload, opts = {}) => {
    const idempKey = String(opts?.idempotencyKey || payload?.idempotencyKey || '').trim();
    return request('/api/sculptures/publish', {
      method: 'POST',
      ...(idempKey ? { headers: { 'X-Idempotency-Key': idempKey } } : {}),
      body: JSON.stringify(payload)
    });
  },
  adminListSculptures: () => request('/api/admin/sculptures'),
  adminSetVisibility: (id, hidden, reason) =>
    request(`/api/admin/sculptures/${encodeURIComponent(id)}/visibility`, {
      method: 'POST',
      body: JSON.stringify({ hidden, reason })
    }),
  getChatKeyBackup: () => request('/api/chat/key-backup'),
  saveChatKeyBackup: (payload) =>
    request('/api/chat/key-backup', {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  deleteChatKeyBackup: () =>
    request('/api/chat/key-backup', {
      method: 'DELETE'
    }),
  initLandChat: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/init`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateLandChatClue: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/clue`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  enterLandChat: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/enter`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  requestLandChatGrant: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/request-grant`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  claimClueLandChatGrant: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/claim-grant`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listLandPendingGrants: (landId) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/pending-grants`),
  submitLandChatGrant: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/grants`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  postLandChatMessage: (landId, payload) =>
    request(`/api/lands/${encodeURIComponent(landId)}/chat/messages`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  // Backward-compatible aliases (route to Land endpoints when given a GLAND-* parcel ID)
  initSculptureChat: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/init`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  updateSculptureChatClue: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/clue`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  enterSculptureChat: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/enter`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  requestSculptureChatGrant: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/request-grant`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  claimClueChatGrant: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/claim-grant`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  listPendingChatGrants: () => request('/api/chat/pending-grants'),
  listSculpturePendingGrants: (id) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/pending-grants`
    ),
  submitSculptureChatGrant: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/grants`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  postSculptureChatMessage: (id, payload) =>
    request(
      `/api/${/^GLAND-/i.test(String(id || '')) ? 'lands' : 'sculptures'}/${encodeURIComponent(id)}/chat/messages`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  getAgentSpec: () => request('/api/agent/spec'),
  createAgentSession: (payload) =>
    request('/api/agent/sessions', { method: 'POST', body: JSON.stringify(payload) }),
  getAgentSession: (code) =>
    request(`/api/agent/sessions/${encodeURIComponent(code)}`),
  listDrafts: () => request('/api/drafts'),
  getDraft: (id) => request(`/api/drafts/${encodeURIComponent(id)}`),
  saveDraft: (payload) =>
    request('/api/drafts', { method: 'POST', body: JSON.stringify(payload) }),
  deleteDraft: (id) =>
    request(`/api/drafts/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getMcpSpec: () => request('/api/mcp/spec'),
  listMcpPairings: () => request('/api/mcp/pairings'),
  createMcpPairing: (payload = {}) =>
    request('/api/mcp/pairings', { method: 'POST', body: JSON.stringify(payload) }),
  connectMcpPairing: (payload = {}) =>
    request('/api/mcp/pairings/connect', { method: 'POST', body: JSON.stringify(payload) }),
  disconnectMcpPairing: (code) =>
    request(`/api/mcp/pairings/${encodeURIComponent(code)}/disconnect`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  updateSculpture: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}`, {
      method: 'PUT',
      body: JSON.stringify(payload)
    }),
  setSculptureVisibility: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/visibility`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  deleteSculpture: (id) =>
    request(`/api/sculptures/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  updateLandParcel: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/update`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  createSculptureOnLand: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/sculptures`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listPendingSignatures: ({ includeHistory = false } = {}) =>
    request(`/api/signatures/pending${includeHistory ? '?includeHistory=1' : ''}`),
  listSignatureHistory: (limit = 40) =>
    request(`/api/signatures/history?limit=${encodeURIComponent(String(limit))}`),
  createPublishSignatureRequest: (payload) =>
    request('/api/signatures/requests', { method: 'POST', body: JSON.stringify(payload) }),
  getSignatureRequest: (id, pairingCode = '') =>
    request(
      `/api/signatures/requests/${encodeURIComponent(id)}${
        pairingCode ? `?pairingCode=${encodeURIComponent(pairingCode)}` : ''
      }`
    ),
  mobileSignRequest: (id, payload = {}) =>
    request(`/api/signatures/requests/${encodeURIComponent(id)}/mobile-sign`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  rejectSignatureRequest: (id) =>
    request(`/api/signatures/requests/${encodeURIComponent(id)}/reject`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  getSculpturePinMeta: (id) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/pins/meta`),
  getOwnerPinSeal: (id) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/pins/owner-seal`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  saveEncryptedPinBatch: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/pins/batch`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  issueParcelPinChallenge: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/pins/challenge`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  unlockPinnedIpfsBatch: (id, payload) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/pins/unlock`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getMyLands: () => request('/api/lands/mine'),
  getLandDetail: (parcelOrSlug) =>
    request(`/api/lands/${encodeURIComponent(parcelOrSlug)}`),
  recordLandView: (parcelId, { viewType = 'page', lat = null, lng = null } = {}) => {
    let sessionId = '';
    try {
      const key = 'graffiland_view_session_id';
      sessionId = window.sessionStorage?.getItem(key) || '';
      if (!sessionId) {
        sessionId =
          typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
            ? crypto.randomUUID().replace(/-/g, '')
            : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
        window.sessionStorage?.setItem(key, sessionId);
      }
    } catch {
      sessionId = '';
    }
    return request(`/api/lands/${encodeURIComponent(parcelId)}/view`, {
      method: 'POST',
      body: JSON.stringify({
        viewType: viewType === 'in_person' ? 'in_person' : 'page',
        sessionId,
        ...(Number.isFinite(Number(lat)) ? { lat: Number(lat) } : {}),
        ...(Number.isFinite(Number(lng)) ? { lng: Number(lng) } : {})
      })
    });
  },
  recordLandEngagementHeartbeat: (
    parcelId,
    {
      sessionId = '',
      visitMode = 'web_3d',
      entrySource = 'direct',
      deltaMs = 0,
      interactionsDelta = 0,
      lat = null,
      lng = null,
      useBeacon = false
    } = {}
  ) => {
    let resolvedSessionId = String(sessionId || '').trim();
    if (!resolvedSessionId) {
      try {
        const key = 'graffiland_view_session_id';
        resolvedSessionId = window.sessionStorage?.getItem(key) || '';
        if (!resolvedSessionId) {
          resolvedSessionId =
            typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
              ? crypto.randomUUID().replace(/-/g, '')
              : `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`;
          window.sessionStorage?.setItem(key, resolvedSessionId);
        }
      } catch {
        resolvedSessionId = `${Date.now().toString(36)}hb`;
      }
    }
    const payload = {
      sessionId: resolvedSessionId,
      visitMode,
      entrySource,
      deltaMs: Math.max(0, Math.round(Number(deltaMs || 0))),
      interactionsDelta: Math.max(0, Math.round(Number(interactionsDelta || 0))),
      ...(Number.isFinite(Number(lat)) ? { lat: Number(lat) } : {}),
      ...(Number.isFinite(Number(lng)) ? { lng: Number(lng) } : {})
    };
    const path = `/api/lands/${encodeURIComponent(parcelId)}/engagement/heartbeat`;
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const url = `${API_BASE}${path}`;
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        if (navigator.sendBeacon(url, blob)) {
          return Promise.resolve({ ok: true, beacon: true });
        }
      } catch {
        // Fallback to keepalive fetch below
      }
    }
    return request(path, {
      method: 'POST',
      keepalive: Boolean(useBeacon),
      body: JSON.stringify(payload)
    });
  },
  recordEntityEngagement: (
    {
      entityType = '',
      entityId = '',
      parcelId = '',
      eventKind = 'view',
      dwellDeltaSec = 0,
      completionSec = 0,
      loadTimeMs = 0,
      dropOffStep = null,
      targetParcelId = '',
      useBeacon = false
    } = {}
  ) => {
    let sessionId = '';
    try {
      sessionId = window.sessionStorage?.getItem('graffiland_view_session_id') || '';
    } catch {
      sessionId = '';
    }
    const payload = {
      entityType,
      entityId,
      parcelId,
      sessionId,
      eventKind,
      ...(Number(dwellDeltaSec) > 0 ? { dwellDeltaSec: Number(dwellDeltaSec) } : {}),
      ...(Number(completionSec) > 0 ? { completionSec: Number(completionSec) } : {}),
      ...(Number(loadTimeMs) > 0 ? { loadTimeMs: Number(loadTimeMs) } : {}),
      ...(dropOffStep !== null && dropOffStep !== undefined ? { dropOffStep } : {}),
      ...(targetParcelId ? { targetParcelId } : {})
    };
    if (useBeacon && typeof navigator !== 'undefined' && typeof navigator.sendBeacon === 'function') {
      try {
        const blob = new Blob([JSON.stringify(payload)], { type: 'application/json' });
        if (navigator.sendBeacon(`${API_BASE}/api/engagement/entity`, blob)) {
          return Promise.resolve({ ok: true, beacon: true });
        }
      } catch {
        // Fallback to fetch
      }
    }
    return request('/api/engagement/entity', {
      method: 'POST',
      keepalive: Boolean(useBeacon),
      body: JSON.stringify(payload)
    });
  },
  queryLandsAnalytics: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, Array.isArray(v) ? v.join(',') : String(v));
    }
    const q = qs.toString();
    return request(`/api/lands/analytics${q ? `?${q}` : ''}`);
  },
  getSingleLandAnalytics: (parcelId, { window = '30d' } = {}) => {
    const qs = new URLSearchParams();
    if (window) qs.set('window', String(window));
    const q = qs.toString();
    return request(`/api/lands/${encodeURIComponent(parcelId)}/analytics${q ? `?${q}` : ''}`);
  },
  recommendLandSpots: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const q = qs.toString();
    return request(`/api/lands/recommend-spots${q ? `?${q}` : ''}`);
  },
  queryLandObjectsAnalytics: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const q = qs.toString();
    return request(`/api/objects/analytics${q ? `?${q}` : ''}`);
  },
  queryActivityAnalytics: (params = {}) => {
    const qs = new URLSearchParams();
    for (const [k, v] of Object.entries(params || {})) {
      if (v === undefined || v === null || v === '') continue;
      qs.set(k, String(v));
    }
    const q = qs.toString();
    return request(`/api/activities/analytics${q ? `?${q}` : ''}`);
  },
  validateModelUrl: (payload) =>
    request('/api/models/validate-url', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateLandSettings: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/settings`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateLandOgSettings: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/og-settings`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  uploadSculptureOgPreview: (sculptureId, payload) =>
    request(`/api/sculptures/${encodeURIComponent(sculptureId)}/og-preview`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  uploadSculptureThumbnailPreview: (sculptureId, payload) =>
    request(`/api/sculptures/${encodeURIComponent(sculptureId)}/thumbnail-preview`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listLandContributors: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/contributors`),
  searchPublicProfiles: (q, { parcelId = '', limit = 10, includeSelf = false } = {}) => {
    const params = new URLSearchParams();
    if (q) params.set('q', String(q));
    if (parcelId) params.set('parcelId', String(parcelId));
    if (limit) params.set('limit', String(limit));
    if (includeSelf) params.set('includeSelf', '1');
    return request(`/api/profiles/search?${params.toString()}`);
  },
  addLandContributor: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/contributors`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  removeLandContributor: (parcelId, contributorSub) =>
    request(
      `/api/lands/${encodeURIComponent(parcelId)}/contributors/${encodeURIComponent(contributorSub)}`,
      { method: 'DELETE' }
    ),
  listLandChatWhitelist: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/chat-whitelist`),
  addLandChatWhitelistMember: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/chat-whitelist`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  removeLandChatWhitelistMember: (parcelId, userSub) =>
    request(
      `/api/lands/${encodeURIComponent(parcelId)}/chat-whitelist/${encodeURIComponent(userSub)}`,
      { method: 'DELETE' }
    ),
  eraseLand: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/erase`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getSculptureRevisions: (id) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/revisions`),
  rollbackSculptureRevision: (id, revNum) =>
    request(`/api/sculptures/${encodeURIComponent(id)}/revisions/${Number(revNum)}/rollback`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  saveParcelLandmarkPack: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/landmark-pack`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  fetchParcelLandmarkPack: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/landmark-pack/fetch`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  contributeParcelCalibration: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId || 'nearby')}/calibration/contribute`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  reportCalibrationDrift: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId || 'nearby')}/calibration/drift`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  updateLandSecurityPolicy: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/security`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getPasskeyStatus: () => request('/api/passkeys/status'),
  getPasskeyRegistrationOptions: () =>
    request('/api/passkeys/register/options', {
      method: 'POST',
      body: JSON.stringify({})
    }),
  verifyPasskeyRegistration: (payload) =>
    request('/api/passkeys/register/verify', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  deletePasskey: (id) =>
    request(`/api/passkeys/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  getAdminMetrics: () => request('/api/admin/metrics'),
  getAdminAbuse: () => request('/api/admin/abuse'),
  adminClearAbuseActor: (actorKey, note = '') =>
    request('/api/admin/abuse/clear', {
      method: 'POST',
      body: JSON.stringify({ actorKey, note })
    }),
  adminMuteAbuseActor: (actorKey, { durationHours = 24, suppressTicker = true, addStrikes = 5, note = '' } = {}) =>
    request('/api/admin/abuse/mute', {
      method: 'POST',
      body: JSON.stringify({ actorKey, durationHours, suppressTicker, addStrikes, note })
    }),
  scoutLands: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.lat !== undefined && params.lng !== undefined) {
      qs.set('lat', String(params.lat));
      qs.set('lng', String(params.lng));
    }
    if (params.radiusMeters !== undefined) qs.set('radiusMeters', String(params.radiusMeters));
    if (params.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/lands/scout${suffix}`);
  },
  getNearbyQuests: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.lat !== undefined && params.lng !== undefined) {
      qs.set('lat', String(params.lat));
      qs.set('lng', String(params.lng));
    }
    if (params.radiusMeters !== undefined) qs.set('radiusMeters', String(params.radiusMeters));
    if (params.status) qs.set('status', params.status);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/quests/nearby${suffix}`);
  },
  checkLandName: (name, excludeParcelId = '') => {
    const qs = new URLSearchParams({ name: String(name || '') });
    if (excludeParcelId) qs.set('excludeParcelId', String(excludeParcelId));
    return request(`/api/lands/check-name?${qs.toString()}`);
  },
  getNotifications: (
    limit = 40,
    { unreadOnly = false, offset = 0, search = '', category = '', status = '', history = false } = {}
  ) => {
    const parts = [`limit=${encodeURIComponent(String(limit))}`];
    if (unreadOnly) parts.push('unreadOnly=1');
    if (history) parts.push('history=1');
    if (Number(offset) > 0) parts.push(`offset=${encodeURIComponent(String(Math.floor(Number(offset))))}`);
    const cleanStatus = String(status || '').trim();
    if (cleanStatus && cleanStatus !== 'all') parts.push(`status=${encodeURIComponent(cleanStatus)}`);
    const cleanCat = String(category || '').trim();
    if (cleanCat && cleanCat !== 'all') parts.push(`category=${encodeURIComponent(cleanCat)}`);
    const cleanSearch = String(search || '').trim();
    if (cleanSearch) parts.push(`q=${encodeURIComponent(cleanSearch)}`);
    return request(`/api/notifications?${parts.join('&')}`);
  },
  markNotificationsRead: (payload = { markAll: true }) =>
    request('/api/notifications/read', { method: 'POST', body: JSON.stringify(payload) }),
  updateNotificationPreferences: (patch) =>
    request('/api/notifications/preferences', { method: 'PATCH', body: JSON.stringify(patch) }),
  recordNotificationResponse: (payload) =>
    request('/api/notifications/respond', { method: 'POST', body: JSON.stringify(payload || {}) }),
  getWebPushConfig: () => request('/api/notifications/push/config'),
  subscribeWebPush: (subscription, meta = {}) =>
    request('/api/notifications/push/subscribe', {
      method: 'POST',
      body: JSON.stringify({ subscription, ...meta })
    }),
  unsubscribeWebPush: (endpoint = '') =>
    request('/api/notifications/push/unsubscribe', {
      method: 'POST',
      body: JSON.stringify({ endpoint })
    }),
  deleteNotification: (id) =>
    request(`/api/notifications/${encodeURIComponent(id)}`, { method: 'DELETE' }),
  clearNotifications: (scope = 'all') =>
    request(`/api/notifications?scope=${encodeURIComponent(scope)}`, { method: 'DELETE' }),
  claimLand: (payload) =>
    request('/api/lands/claim', { method: 'POST', body: JSON.stringify(payload) }),
  updateLandVolume: (parcelId, volume) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/volume`, {
      method: 'POST',
      body: JSON.stringify({ volume })
    }),
  searchLocations: (query, bias = null, limit = 8) => {
    const qs = new URLSearchParams({ q: String(query || ''), limit: String(limit) });
    if (bias && Number.isFinite(Number(bias.lat)) && Number.isFinite(Number(bias.lng))) {
      qs.set('lat', String(bias.lat));
      qs.set('lng', String(bias.lng));
    }
    return request(`/api/geocode/search?${qs.toString()}`);
  },
  resolvePlace: (placeId, bias = null) => {
    const qs = new URLSearchParams({ placeId: String(placeId || '') });
    if (bias && Number.isFinite(Number(bias.lat)) && Number.isFinite(Number(bias.lng))) {
      qs.set('lat', String(bias.lat));
      qs.set('lng', String(bias.lng));
    }
    return request(`/api/geocode/place?${qs.toString()}`);
  },
  reverseGeocode: (lat, lng) => {
    const qs = new URLSearchParams({
      lat: String(Number(lat).toFixed(6)),
      lng: String(Number(lng).toFixed(6))
    });
    return request(`/api/geocode/reverse?${qs.toString()}`);
  },
  getLandTelemetry: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/telemetry`),
  checkInToLand: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/checkin`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getLandArchives: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.q) qs.set('q', String(params.q));
    if (params.reason && params.reason !== 'all') qs.set('reason', String(params.reason));
    if (params.steward) qs.set('steward', String(params.steward));
    if (params.limit !== undefined) qs.set('limit', String(params.limit));
    if (params.offset !== undefined) qs.set('offset', String(params.offset));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/archive${suffix}`);
  },
  getLandArchiveDetail: (id) =>
    request(`/api/archive/${encodeURIComponent(id)}`),
  listMarketplaceListings: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.status) qs.set('status', params.status);
    if (params.parcel) qs.set('parcel', params.parcel);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/marketplace/listings${suffix}`);
  },
  createMarketplaceListing: (payload) =>
    request('/api/marketplace/listings', { method: 'POST', body: JSON.stringify(payload) }),
  buyMarketplaceListing: (listingId, payload = {}) =>
    request(`/api/marketplace/listings/${encodeURIComponent(listingId)}/buy`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getLandDeed: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/deed`),
  transferLandDeed: (parcelId, payload) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/transfer`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  syncLandDeed: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/deed/sync`, {
      method: 'POST'
    }),
  listLandMarketplace: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.parcel) qs.set('parcel', params.parcel);
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/marketplace/lands${suffix}`);
  },
  listLandForSale: (payload) =>
    request('/api/marketplace/lands/list', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  cancelLandListing: (listingId) =>
    request(`/api/marketplace/lands/listings/${encodeURIComponent(listingId)}/cancel`, {
      method: 'POST'
    }),
  buyLandListing: (listingId, payload = {}) =>
    request(`/api/marketplace/lands/listings/${encodeURIComponent(listingId)}/buy`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getAgentLeaderboard: (limit = 25) =>
    request(`/api/agents/leaderboard?limit=${encodeURIComponent(String(limit))}`),
  getEconomySplits: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.parcel) qs.set('parcel', params.parcel);
    if (params.address) qs.set('address', params.address);
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/economy/splits${suffix}`);
  },
  searchCatalog: ({ q = '', source = 'all', sort = '', limit = 12, random = false, seed = '' } = {}) => {
    const qs = new URLSearchParams();
    if (q) qs.set('q', String(q));
    if (source && source !== 'all') qs.set('source', String(source));
    if (sort && sort !== 'relevance') qs.set('sort', String(sort));
    if (limit) qs.set('limit', String(limit));
    if (random) qs.set('random', '1');
    if (seed) qs.set('seed', String(seed));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/catalog/search${suffix}`);
  },
  getSnapshotStatus: () => request('/api/snapshots/status'),
  recordSnapshotLandVisit: (parcelId = '') =>
    request('/api/snapshots/visit', {
      method: 'POST',
      body: JSON.stringify({ parcelId })
    }),
  listSnapshots: () => request('/api/snapshots'),
  listPublicSnapshots: (params = {}) => {
    const qs = new URLSearchParams();
    if (Number.isFinite(Number(params.limit))) qs.set('limit', String(Number(params.limit)));
    if (Number.isFinite(Number(params.offset)) && Number(params.offset) > 0) {
      qs.set('offset', String(Number(params.offset)));
    }
    if (params.parcelId) qs.set('parcelId', String(params.parcelId).trim());
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/snapshots/public${suffix}`);
  },
  getSnapshot: (id) => request(`/api/snapshots/${encodeURIComponent(id)}`),
  createSnapshot: (payload) =>
    request('/api/snapshots', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  optInCameraSnapshots: (payload = {}) =>
    request('/api/snapshots/opt-in', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  declinePendingSnapshots: () =>
    request('/api/snapshots/decline', {
      method: 'POST',
      body: JSON.stringify({})
    }),
  reorderSnapshots: (orderedIds = []) =>
    request('/api/snapshots/reorder', {
      method: 'PUT',
      body: JSON.stringify({ orderedIds })
    }),
  deleteSnapshot: (id) =>
    request(`/api/snapshots/${encodeURIComponent(id)}`, {
      method: 'DELETE'
    }),
  // --- SPRAY.LAND Framework PR1/PR2 APIs: Triggers, Links, Proposal Queues & Land DAO Governance ---
  listTriggers: (parcelId, params = {}) => {
    const qs = new URLSearchParams();
    if (params.sculptureId) qs.set('sculptureId', String(params.sculptureId));
    if (params.includeHidden) qs.set('includeHidden', '1');
    if (params.unlockSecret) qs.set('unlockSecret', String(params.unlockSecret));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/lands/${encodeURIComponent(parcelId)}/triggers${suffix}`);
  },
  createTrigger: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/triggers`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  fireTrigger: (triggerId, payload = {}) =>
    request(`/api/triggers/${encodeURIComponent(triggerId)}/fire`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listTriggerAudit: (parcelId, params = {}) => {
    const qs = new URLSearchParams();
    if (params.triggerId) qs.set('triggerId', String(params.triggerId));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/lands/${encodeURIComponent(parcelId)}/triggers/audit${suffix}`);
  },
  listLinks: (parcelId, params = {}) => {
    const qs = new URLSearchParams();
    if (params.sculptureId) qs.set('sculptureId', String(params.sculptureId));
    if (params.includeHidden) qs.set('includeHidden', '1');
    if (Array.isArray(params.unlockedTriggerIds) && params.unlockedTriggerIds.length > 0) {
      qs.set('unlockedTriggerIds', params.unlockedTriggerIds.join(','));
    }
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/lands/${encodeURIComponent(parcelId)}/links${suffix}`);
  },
  createLink: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/links`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  deleteLink: (linkId, payload = {}) =>
    request(`/api/links/${encodeURIComponent(linkId)}`, {
      method: 'DELETE',
      body: JSON.stringify(payload)
    }),
  listProposals: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.parcelId) qs.set('parcelId', String(params.parcelId));
    if (Array.isArray(params.parcelIds) && params.parcelIds.length > 0) {
      qs.set('parcelIds', params.parcelIds.map((p) => String(p || '').trim()).filter(Boolean).join(','));
    }
    if (params.governedOnly) qs.set('governedOnly', '1');
    if (params.queueType) qs.set('queueType', String(params.queueType));
    if (params.status) qs.set('status', String(params.status));
    if (params.mine) qs.set('mine', '1');
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/proposals${suffix}`);
  },
  listLandProposals: (parcelId, params = {}) => {
    const qs = new URLSearchParams();
    if (params.queueType) qs.set('queueType', String(params.queueType));
    if (params.status) qs.set('status', String(params.status));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/lands/${encodeURIComponent(parcelId)}/proposals${suffix}`);
  },
  getProposalStatus: (proposalId) =>
    request(`/api/proposals/${encodeURIComponent(proposalId)}`),
  createProposal: (payload = {}) =>
    request('/api/proposals', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  respondToProposal: (proposalId, payload = {}) =>
    request(`/api/proposals/${encodeURIComponent(proposalId)}/respond`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listGovernedLands: () => request('/api/governance/lands'),
  listDaoEligibleLands: () => request('/api/dao/eligible-lands'),
  getLandDao: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao`),
  getLandDaoEligibility: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/eligibility`),
  dismissLandDaoEligibility: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/eligibility/dismiss`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  createDaoActivationChallenge: (parcelId) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/challenge`, {
      method: 'POST',
      body: JSON.stringify({})
    }),
  activateLandDao: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/activate`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  createDaoProposal: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/proposals`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  voteDaoProposal: (parcelId, proposalId, payload = {}) =>
    request(
      `/api/lands/${encodeURIComponent(parcelId)}/dao/proposals/${encodeURIComponent(proposalId)}/vote`,
      {
        method: 'POST',
        body: JSON.stringify(payload)
      }
    ),
  recordTreasuryDeposit: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/dao/treasury/deposits`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getTreasurySpendBundle: (parcelId, proposalId) =>
    request(
      `/api/lands/${encodeURIComponent(parcelId)}/dao/treasury/proposals/${encodeURIComponent(proposalId)}/bundle`
    ),
  // --- SPRAY.LAND Framework PR3 APIs: Transport, Physical Object Consensus Keys & Declarative Activities ---
  resolveViewportTransport: (payload = {}) =>
    request('/api/transport/viewport', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  proposeEntityTransport: (payload = {}) =>
    request('/api/transport/propose', {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  executeTransport: (transportId, payload = {}) =>
    request(`/api/transport/${encodeURIComponent(transportId)}/execute`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  listTransports: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.parcelId) qs.set('parcelId', String(params.parcelId));
    if (params.sculptureId) qs.set('sculptureId', String(params.sculptureId));
    if (params.status) qs.set('status', String(params.status));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/transport${suffix}`);
  },
  listPhysicalConsensusKeys: (parcelId, { includeDisabled = false } = {}) =>
    request(
      `/api/lands/${encodeURIComponent(parcelId)}/consensus-keys${includeDisabled ? '?includeDisabled=1' : ''}`
    ),
  registerPhysicalConsensusKey: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/consensus-keys`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  submitConsensusAttestation: (keyObjectId, payload = {}) =>
    request(`/api/consensus-keys/${encodeURIComponent(keyObjectId)}/attest`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  getConsensusStatus: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.keyObjectId) qs.set('keyObjectId', String(params.keyObjectId));
    if (params.sessionId) qs.set('sessionId', String(params.sessionId));
    if (params.parcelId) qs.set('parcelId', String(params.parcelId));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/consensus-keys/status${suffix}`);
  },
  listActivityTemplates: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.category) qs.set('category', String(params.category));
    if (params.difficulty) qs.set('difficulty', String(params.difficulty));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/activities/templates${suffix}`);
  },
  validateActivity: (definition = {}) =>
    request('/api/activities/validate', {
      method: 'POST',
      body: JSON.stringify({ definition })
    }),
  listActivities: (params = {}) => {
    const qs = new URLSearchParams();
    if (params.parcelId) qs.set('parcelId', String(params.parcelId));
    if (params.category) qs.set('category', String(params.category));
    if (params.status) qs.set('status', String(params.status));
    if (params.limit) qs.set('limit', String(params.limit));
    const suffix = qs.toString() ? `?${qs.toString()}` : '';
    return request(`/api/activities${suffix}`);
  },
  getActivity: (activityId) =>
    request(`/api/activities/${encodeURIComponent(activityId)}`),
  createActivity: (parcelId, payload = {}) =>
    request(`/api/lands/${encodeURIComponent(parcelId)}/activities`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  recordActivityPlay: (activityId, payload = {}) =>
    request(`/api/activities/${encodeURIComponent(activityId)}/play`, {
      method: 'POST',
      body: JSON.stringify(payload)
    }),
  deleteActivity: (activityId) =>
    request(`/api/activities/${encodeURIComponent(activityId)}`, {
      method: 'DELETE'
    })
};
