// The admin console is served from admin.spray.land (behind Cloudflare Access) and calls its API on
// that same origin, so the Access session/JWT covers every request. It deliberately ignores
// VITE_API_BASE (which points the public site at api.spray.land). Vite dev proxies /api locally.
export const ADMIN_API_BASE = '';

const SESSION_TOKEN_KEY = 'graffiland_token';
const STEP_UP_TOKEN_KEY = 'sprayland_admin_stepup_token';
const STEP_UP_EXP_KEY = 'sprayland_admin_stepup_exp';

export function getAdminSessionToken() {
  try {
    return (
      window.sessionStorage.getItem(SESSION_TOKEN_KEY) ||
      window.localStorage.getItem(SESSION_TOKEN_KEY) ||
      ''
    );
  } catch {
    return '';
  }
}

export function setAdminSessionToken(token) {
  try {
    if (token) {
      window.sessionStorage.setItem(SESSION_TOKEN_KEY, token);
    } else {
      window.sessionStorage.removeItem(SESSION_TOKEN_KEY);
      window.localStorage.removeItem(SESSION_TOKEN_KEY);
    }
  } catch {
    // ignore storage errors
  }
}

export function getAdminStepUpToken() {
  try {
    const token = window.sessionStorage.getItem(STEP_UP_TOKEN_KEY) || '';
    const exp = window.sessionStorage.getItem(STEP_UP_EXP_KEY) || '';
    if (!token) return '';
    if (exp && Date.parse(exp) <= Date.now()) {
      clearAdminStepUpToken();
      return '';
    }
    return token;
  } catch {
    return '';
  }
}

export function setAdminStepUpToken(token, expiresAt = '') {
  try {
    if (token) {
      window.sessionStorage.setItem(STEP_UP_TOKEN_KEY, token);
      if (expiresAt) window.sessionStorage.setItem(STEP_UP_EXP_KEY, expiresAt);
    } else {
      clearAdminStepUpToken();
    }
  } catch {
    // ignore storage errors
  }
}

export function clearAdminStepUpToken() {
  try {
    window.sessionStorage.removeItem(STEP_UP_TOKEN_KEY);
    window.sessionStorage.removeItem(STEP_UP_EXP_KEY);
  } catch {
    // ignore storage errors
  }
}

function buildUrl(path) {
  if (/^https?:\/\//i.test(path)) return path;
  return `${ADMIN_API_BASE}${path}`;
}

async function adminFetch(path, { method = 'GET', body = undefined, extraHeaders = {} } = {}) {
  const headers = {
    Accept: 'application/json',
    ...extraHeaders
  };
  const sessionToken = getAdminSessionToken();
  if (sessionToken) {
    headers.Authorization = `Bearer ${sessionToken}`;
  }
  const stepUpToken = getAdminStepUpToken();
  if (stepUpToken) {
    headers['X-Admin-Step-Up'] = stepUpToken;
  }
  if (body !== undefined) {
    headers['Content-Type'] = 'application/json';
  }
  const res = await fetch(buildUrl(path), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined
  });
  const text = await res.text();
  let data = null;
  try {
    data = text ? JSON.parse(text) : {};
  } catch {
    data = { raw: text };
  }
  if (!res.ok) {
    const err = new Error(data?.error || `HTTP ${res.status}`);
    err.status = res.status;
    err.code = data?.code || '';
    err.payload = data;
    if (res.status === 428 && err.code === 'STEP_UP_REQUIRED') {
      clearAdminStepUpToken();
    }
    throw err;
  }
  return data;
}

async function adminDownloadCsv(path, fallbackFilename) {
  const headers = { Accept: 'text/csv' };
  const sessionToken = getAdminSessionToken();
  if (sessionToken) headers.Authorization = `Bearer ${sessionToken}`;
  const stepUpToken = getAdminStepUpToken();
  if (stepUpToken) headers['X-Admin-Step-Up'] = stepUpToken;
  const res = await fetch(buildUrl(path), { method: 'GET', headers });
  if (!res.ok) {
    const errText = await res.text().catch(() => '');
    throw new Error(errText || `Export failed (HTTP ${res.status})`);
  }
  const blob = await res.blob();
  const objUrl = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = objUrl;
  a.download = fallbackFilename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(objUrl), 2500);
}

function b64UrlToUint8(b64url) {
  let b64 = String(b64url || '').replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4 !== 0) b64 += '=';
  const bin = atob(b64);
  const out = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i += 1) out[i] = bin.charCodeAt(i);
  return out;
}

function bufToB64Url(buf) {
  const bytes = buf instanceof Uint8Array ? buf : new Uint8Array(buf);
  let bin = '';
  for (let i = 0; i < bytes.length; i += 1) bin += String.fromCharCode(bytes[i]);
  return btoa(bin).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export async function performPasskeyStepUp() {
  if (
    typeof window === 'undefined' ||
    !window.PublicKeyCredential ||
    !navigator.credentials?.get
  ) {
    throw new Error('Hardware Passkeys (WebAuthn) are not supported in this browser.');
  }
  const start = await adminFetch('/api/admin/v2/auth/step-up/options', { method: 'POST' });
  const opts = start?.options;
  if (!opts?.challenge) throw new Error('Invalid Passkey step-up challenge.');

  const allowCredentials = Array.isArray(opts.allowCredentials)
    ? opts.allowCredentials
        .filter(Boolean)
        .map((id) => ({ type: 'public-key', id: b64UrlToUint8(id) }))
    : [];

  const cred = await navigator.credentials.get({
    publicKey: {
      challenge: b64UrlToUint8(opts.challenge),
      ...(opts.rpId ? { rpId: opts.rpId } : {}),
      ...(allowCredentials.length > 0 ? { allowCredentials } : {}),
      userVerification: 'preferred',
      timeout: opts.timeout || 60000
    }
  });
  if (!cred || !cred.response) {
    throw new Error('Passkey verification was cancelled.');
  }
  const resp = cred.response;
  const verified = await adminFetch('/api/admin/v2/auth/step-up/verify', {
    method: 'POST',
    body: {
      challenge: opts.challenge,
      assertion: {
        credentialId: cred.id || bufToB64Url(cred.rawId),
        clientDataJSON: bufToB64Url(resp.clientDataJSON),
        authenticatorData: bufToB64Url(resp.authenticatorData),
        signature: bufToB64Url(resp.signature)
      }
    }
  });
  if (verified?.stepUp?.token) {
    setAdminStepUpToken(verified.stepUp.token, verified.stepUp.expiresAt || '');
  }
  return verified?.stepUp;
}

export const adminApi = {
  getPublicConfig: () => adminFetch('/api/config'),
  googleLogin: (payload) => adminFetch('/api/auth/google', { method: 'POST', body: payload }),
  getMe: () => adminFetch('/api/admin/v2/me'),
  revokeStepUp: async () => {
    try {
      await adminFetch('/api/admin/v2/auth/step-up/revoke', { method: 'POST' });
    } finally {
      clearAdminStepUpToken();
    }
  },
  getOverview: () => adminFetch('/api/admin/v2/overview'),
  searchUsers: ({ q = '', filter = 'all', limit = 40, offset = 0, redact = false } = {}) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (filter && filter !== 'all') p.set('filter', filter);
    p.set('limit', String(limit));
    if (offset) p.set('offset', String(offset));
    if (redact) p.set('redact', '1');
    return adminFetch(`/api/admin/v2/users?${p.toString()}`);
  },
  getUser360: (userId, { redact = false } = {}) =>
    adminFetch(`/api/admin/v2/users/${encodeURIComponent(userId)}${redact ? '?redact=1' : ''}`),
  searchLands: ({ q = '', filter = 'all', limit = 40, offset = 0 } = {}) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (filter && filter !== 'all') p.set('filter', filter);
    p.set('limit', String(limit));
    if (offset) p.set('offset', String(offset));
    return adminFetch(`/api/admin/v2/lands?${p.toString()}`);
  },
  setLandFreeze: (parcelId, frozen, reason = '') =>
    adminFetch(`/api/admin/v2/lands/${encodeURIComponent(parcelId)}/freeze`, {
      method: 'POST',
      body: { frozen, reason }
    }),
  purgeLandOg: (parcelId) =>
    adminFetch(`/api/admin/v2/lands/${encodeURIComponent(parcelId)}/purge-og`, { method: 'POST' }),
  listSculptures: () => adminFetch('/api/admin/sculptures'),
  setSculptureVisibility: (id, hidden, reason = '') =>
    adminFetch(`/api/admin/sculptures/${encodeURIComponent(id)}/visibility`, {
      method: 'POST',
      body: { hidden, reason }
    }),
  listSignatureQueue: ({ status = 'pending', parcelId = '', limit = 80 } = {}) => {
    const p = new URLSearchParams();
    if (status) p.set('status', status);
    if (parcelId) p.set('parcelId', parcelId);
    p.set('limit', String(limit));
    return adminFetch(`/api/admin/v2/queue/signatures?${p.toString()}`);
  },
  cancelSignatureRequest: (requestId, reason = '') =>
    adminFetch(`/api/admin/v2/queue/signatures/${encodeURIComponent(requestId)}/cancel`, {
      method: 'POST',
      body: { reason }
    }),
  getAbuseReport: () => adminFetch('/api/admin/abuse'),
  clearAbuseActor: (actorKey, note = '') =>
    adminFetch('/api/admin/abuse/clear', { method: 'POST', body: { actorKey, note } }),
  muteAbuseActor: (actorKey, opts = {}) =>
    adminFetch('/api/admin/abuse/mute', { method: 'POST', body: { actorKey, ...opts } }),
  offloadMediaBatch: (maxRows = 25) =>
    adminFetch('/api/admin/media/offload-batch', { method: 'POST', body: { maxRows } }),
  searchAgents: ({ q = '', limit = 50 } = {}) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    p.set('limit', String(limit));
    return adminFetch(`/api/admin/v2/agents?${p.toString()}`);
  },
  listActions: ({ category = '', action = '', userId = '', parcelId = '', status = '', sinceHours = 24, limit = 80 } = {}) => {
    const p = new URLSearchParams();
    if (category) p.set('category', category);
    if (action) p.set('action', action);
    if (userId) p.set('userId', userId);
    if (parcelId) p.set('parcelId', parcelId);
    if (status) p.set('status', status);
    if (sinceHours) p.set('sinceHours', String(sinceHours));
    p.set('limit', String(limit));
    return adminFetch(`/api/admin/v2/actions?${p.toString()}`);
  },
  exportActionsCsv: (filters = {}) => {
    const p = new URLSearchParams({ format: 'csv', limit: '250' });
    for (const [k, v] of Object.entries(filters)) {
      if (v) p.set(k, String(v));
    }
    return adminDownloadCsv(`/api/admin/v2/actions?${p.toString()}`, `sprayland-actions-${Date.now()}.csv`);
  },
  flushBasin: () => adminFetch('/api/admin/v2/actions/flush-basin', { method: 'POST' }),
  getSchemaInventory: () => adminFetch('/api/admin/v2/schema'),
  getRbac: () => adminFetch('/api/admin/v2/rbac'),
  grantRole: (payload) => adminFetch('/api/admin/v2/rbac/grant', { method: 'POST', body: payload }),
  revokeRole: (payload) => adminFetch('/api/admin/v2/rbac/revoke', { method: 'POST', body: payload }),
  listAudit: ({ action = '', actor = '', limit = 80 } = {}) => {
    const p = new URLSearchParams({ limit: String(limit) });
    if (action) p.set('action', action);
    if (actor) p.set('actor', actor);
    return adminFetch(`/api/admin/v2/audit?${p.toString()}`);
  },
  exportAuditCsv: ({ action = '', actor = '' } = {}) => {
    const p = new URLSearchParams({ format: 'csv', limit: '200' });
    if (action) p.set('action', action);
    if (actor) p.set('actor', actor);
    return adminDownloadCsv(`/api/admin/v2/audit?${p.toString()}`, `sprayland-audit-${Date.now()}.csv`);
  },
  verifyAuditChain: (limit = 500) => adminFetch(`/api/admin/v2/audit/verify?limit=${limit}`),
  getInboxSummary: () => adminFetch('/api/admin/v2/inbox/summary'),
  listInboxThreads: ({ mailbox = 'all', folder = 'inbox', q = '', limit = 50 } = {}) => {
    const p = new URLSearchParams();
    if (mailbox) p.set('mailbox', mailbox);
    if (folder) p.set('folder', folder);
    if (q) p.set('q', q);
    p.set('limit', String(limit));
    return adminFetch(`/api/admin/v2/inbox/threads?${p.toString()}`);
  },
  getInboxThread: (threadId, { markRead = true } = {}) =>
    adminFetch(`/api/admin/v2/inbox/threads/${encodeURIComponent(threadId)}?markRead=${markRead ? '1' : '0'}`),
  updateInboxThread: (threadId, payload) =>
    adminFetch(`/api/admin/v2/inbox/threads/${encodeURIComponent(threadId)}`, {
      method: 'PATCH',
      body: payload
    }),
  deleteInboxThread: (threadId) =>
    adminFetch(`/api/admin/v2/inbox/threads/${encodeURIComponent(threadId)}`, {
      method: 'DELETE'
    }),
  sendInboxEmail: (payload) =>
    adminFetch('/api/admin/v2/inbox/send', {
      method: 'POST',
      body: payload
    }),
  downloadInboxAttachment: async (messageId, index, filename = 'attachment') => {
    const headers = {};
    const token = getAdminSessionToken();
    if (token) headers.Authorization = `Bearer ${token}`;
    const res = await fetch(
      buildUrl(`/api/admin/v2/inbox/messages/${encodeURIComponent(messageId)}/attachments/${index}`),
      { headers, credentials: 'include' }
    );
    if (!res.ok) throw new Error(`Download failed (HTTP ${res.status})`);
    const blob = await res.blob();
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  },
  previewInboxUxPromotion: (messageId) =>
    adminFetch(`/api/admin/v2/inbox/messages/${encodeURIComponent(messageId)}/promote-ux-cluster`),
  promoteInboxToUxCluster: (messageId, payload) =>
    adminFetch(`/api/admin/v2/inbox/messages/${encodeURIComponent(messageId)}/promote-ux-cluster`, {
      method: 'POST',
      body: payload
    }),
  listUxAgents: ({ q = '', status = 'all', role = 'all', env = 'all' } = {}) => {
    const p = new URLSearchParams();
    if (q) p.set('q', q);
    if (status && status !== 'all') p.set('status', status);
    if (role && role !== 'all') p.set('role', role);
    if (env && env !== 'all') p.set('env', env);
    return adminFetch(`/api/admin/v2/ux-agents?${p.toString()}`);
  },
  exportUxAgentsCsv: () =>
    adminDownloadCsv('/api/admin/v2/ux-agents?format=csv', `sprayland-ux-agents-${Date.now()}.csv`),
  getUxAgentDetail: (agentId) => adminFetch(`/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}`),
  registerUxAgent: (payload) => adminFetch('/api/admin/v2/ux-agents', { method: 'POST', body: payload }),
  updateUxAgentGrant: (agentId, payload) =>
    adminFetch(`/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/grant`, { method: 'PATCH', body: payload }),
  setUxAgentStatus: (agentId, payload) =>
    adminFetch(`/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/status`, { method: 'POST', body: payload }),
  transferUxAgentOwner: (agentId, ownerUserId) =>
    adminFetch(`/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/owner`, {
      method: 'POST',
      body: { ownerUserId }
    }),
  addUxAgentCredential: (agentId, payload) =>
    adminFetch(`/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/credentials`, { method: 'POST', body: payload }),
  revokeUxAgentCredential: (agentId, credId, reason = '') =>
    adminFetch(
      `/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/credentials/${encodeURIComponent(credId)}?reason=${encodeURIComponent(reason)}`,
      { method: 'DELETE' }
    ),
  terminateUxAgentSession: (agentId, sessionId) =>
    adminFetch(
      `/api/admin/v2/ux-agents/${encodeURIComponent(agentId)}/sessions/${encodeURIComponent(sessionId)}`,
      { method: 'DELETE' }
    ),
  getUxAgentReviews: () => adminFetch('/api/admin/v2/ux-agents/reviews'),
  listUxAgentRequests: (status = 'pending') =>
    adminFetch(`/api/admin/v2/ux-agents/requests?status=${encodeURIComponent(status)}`),
  reviewUxAgentRequest: (requestId, payload) =>
    adminFetch(`/api/admin/v2/ux-agents/requests/${encodeURIComponent(requestId)}/review`, {
      method: 'POST',
      body: payload
    }),
  listUxFeedbackClusters: ({ kind = 'all', status = 'open' } = {}) =>
    adminFetch(`/api/admin/v2/ux-agents/clusters?kind=${encodeURIComponent(kind)}&status=${encodeURIComponent(status)}`),
  syncUxGitHubIssues: () => adminFetch('/api/admin/v2/ux-agents/clusters/sync-github', { method: 'POST' }),
  updateUxAgentGuardrails: (payload) =>
    adminFetch('/api/admin/v2/ux-agents/guardrails', { method: 'PATCH', body: payload }),
  setGlobalUxAgentPause: (paused, reason = '') =>
    adminFetch('/api/admin/v2/ux-agents/global-pause', { method: 'POST', body: { paused, reason } }),
  testUxAgentPath: (payload) => adminFetch('/api/admin/v2/ux-agents/test-path', { method: 'POST', body: payload })
};
