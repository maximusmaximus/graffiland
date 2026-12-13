// @ts-check
/**
 * Admin governance, short-lived token exchange, opt-in email-to-cluster promotion,
 * GitHub Issues feedback cluster sync, and lease maintenance for SPRAY.LAND UX Evolution Agents.
 *
 * Reuses `admin_audit_log`, `scrubForbiddenAdminFields`, and `rowsToSafeCsv` from
 * `shared/adminSecurity.mjs`. Zero Node-only imports (D1 + SQLite compatible).
 */
import {
  recordAdminAuditEvent,
  rowsToSafeCsv,
  scrubForbiddenAdminFields,
  sha256Hex
} from './adminSecurity.mjs';
import {
  ALLOWED_SPRAYLAND_VIEWS,
  ALLOWED_UX_AGENT_SCOPES,
  DEFAULT_ALLOWED_REPO,
  DEFAULT_OIDC_ALLOWED_ISSUERS,
  DEFAULT_REPO_VISIBILITY,
  SPRAYLAND_DEFAULT_PATH_ALLOWLIST,
  SPRAYLAND_GLOBAL_PATH_DENYLIST,
  UX_AGENT_JWT_AUD,
  UX_AGENT_MAX_TOKEN_TTL_SEC,
  UX_AGENT_ROLE_PRESETS,
  evaluateFilePath,
  generateOpaqueToken,
  hashCredentialSecret,
  isSafeHttpsUrl,
  normalizeOidcIssuer,
  oidcSubjectMatches,
  signUxAgentJwt,
  verifyAsymmetricJwt,
  verifyCredentialSecret,
  wrapUntrustedFeedback
} from './uxAgentPolicy.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

const VALID_AGENT_TYPES = new Set(['ci', 'ide', 'mcp_client', 'custom']);
const VALID_AUTH_METHODS = new Set([
  'cf_service_token',
  'oidc_federation',
  'private_key_jwt',
  'oauth_device',
  'hashed_secret'
]);
const VALID_ENVS = new Set(['staging', 'prod_aggregated']);
const VALID_KINDS = new Set(['bug', 'feature_request']);
const VALID_SEVERITIES = new Set(['blocker', 'major', 'minor', 'enhancement']);
const SLUG_RE = /^[a-z0-9][a-z0-9-]{2,47}$/;

const SEVERITY_WEIGHT = { blocker: 4, major: 2.5, minor: 1.2, enhancement: 1.0 };

function parseJson(raw, fallback) {
  if (raw === null || raw === undefined || raw === '') return fallback;
  try {
    return JSON.parse(String(raw));
  } catch {
    return fallback;
  }
}

function makeErr(message, statusCode = 400, code = 'BAD_REQUEST') {
  /** @type {any} */
  const err = new Error(message);
  err.statusCode = statusCode;
  err.code = code;
  return err;
}

function addDaysIso(nowMs, days) {
  return new Date(nowMs + days * 86_400_000).toISOString();
}

function cleanStringList(input, { maxItems = 40, maxLen = 180 } = {}) {
  const arr = Array.isArray(input)
    ? input
    : typeof input === 'string'
      ? input.split(/[\n,]/g)
      : [];
  const seen = new Set();
  const out = [];
  for (const item of arr) {
    const clean = String(item || '').trim().slice(0, maxLen);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    out.push(clean);
    if (out.length >= maxItems) break;
  }
  return out;
}

function auditHuman(db, actor, entry) {
  if (!actor) return Promise.resolve(null);
  return recordAdminAuditEvent(db, {
    actorUserId: actor.userId || '',
    actorEmail: actor.email || '',
    actorType: actor.actorType || 'human',
    actorRole: actor.role || 'admin',
    accessMode: actor.accessMode || 'session',
    stepUpId: actor.stepUpId || '',
    ipHash: actor.ipHash || '',
    cfColo: actor.cfColo || '',
    ...entry
  }).catch(() => null);
}

/** @param {DbAdapter} db */
export async function getUxAgentGuardrails(db) {
  await db.run('INSERT OR IGNORE INTO ux_agent_global_guardrails (id) VALUES (1)');
  const row = await db.get('SELECT * FROM ux_agent_global_guardrails WHERE id = 1');
  return {
    globalPaused: Number(row?.global_paused || 0) === 1,
    globalPausedReason: row?.global_paused_reason || '',
    globalPausedByUserId: row?.global_paused_by_user_id || '',
    globalPausedAt: row?.global_paused_at || '',
    minSkillVersion: row?.min_skill_version || '1.0.0',
    maxAccessTokenTtlSec: Number(row?.max_access_token_ttl_sec || UX_AGENT_MAX_TOKEN_TTL_SEC),
    maxGrantTtlDays: Number(row?.max_grant_ttl_days || 90),
    kAnonymityFloor: Number(row?.k_anonymity_floor || 10),
    fleetMaxOpenDraftPrs: Number(row?.fleet_max_open_draft_prs ?? 5),
    tier1MaxChangedLines: Number(row?.tier1_max_changed_lines || 300),
    tier1MaxChangedFiles: Number(row?.tier1_max_changed_files || 6),
    repoVisibility: row?.repo_visibility === 'public' ? 'public' : DEFAULT_REPO_VISIBILITY,
    globalPathDenylist: parseJson(row?.global_path_denylist_json, [...SPRAYLAND_GLOBAL_PATH_DENYLIST]),
    alertConfig: parseJson(row?.alert_config_json, { email: true, slack: false, webhook: false }),
    updatedByUserId: row?.updated_by_user_id || '',
    updatedAt: row?.updated_at || ''
  };
}

/** @param {DbAdapter} db */
export async function updateUxAgentGuardrails(db, patch, actor) {
  const cur = await getUxAgentGuardrails(db);
  const minSkillVersion = /^\d+\.\d+\.\d+$/.test(String(patch?.minSkillVersion || '').trim())
    ? String(patch.minSkillVersion).trim()
    : cur.minSkillVersion;
  const maxGrantTtlDays =
    patch?.maxGrantTtlDays !== undefined
      ? Math.max(1, Math.min(180, Math.round(Number(patch.maxGrantTtlDays) || cur.maxGrantTtlDays)))
      : cur.maxGrantTtlDays;
  const kAnonymityFloor =
    patch?.kAnonymityFloor !== undefined
      ? Math.max(5, Math.min(100, Math.round(Number(patch.kAnonymityFloor) || cur.kAnonymityFloor)))
      : cur.kAnonymityFloor;
  const fleetMaxOpenDraftPrs =
    patch?.fleetMaxOpenDraftPrs !== undefined
      ? Math.max(0, Math.min(25, Math.round(Number(patch.fleetMaxOpenDraftPrs))))
      : cur.fleetMaxOpenDraftPrs;
  const tier1MaxChangedLines =
    patch?.tier1MaxChangedLines !== undefined
      ? Math.max(10, Math.min(1000, Math.round(Number(patch.tier1MaxChangedLines) || cur.tier1MaxChangedLines)))
      : cur.tier1MaxChangedLines;
  const tier1MaxChangedFiles =
    patch?.tier1MaxChangedFiles !== undefined
      ? Math.max(1, Math.min(25, Math.round(Number(patch.tier1MaxChangedFiles) || cur.tier1MaxChangedFiles)))
      : cur.tier1MaxChangedFiles;
  const repoVisibility =
    patch?.repoVisibility === 'public' || patch?.repoVisibility === 'private'
      ? patch.repoVisibility
      : cur.repoVisibility;
  const globalPathDenylist =
    patch?.globalPathDenylist !== undefined
      ? cleanStringList(patch.globalPathDenylist, { maxItems: 80 })
      : cur.globalPathDenylist;
  const alertConfig =
    patch?.alertConfig && typeof patch.alertConfig === 'object'
      ? {
          email: Boolean(patch.alertConfig.email),
          slack: Boolean(patch.alertConfig.slack),
          webhook: Boolean(patch.alertConfig.webhook)
        }
      : cur.alertConfig;
  const now = new Date().toISOString();

  await db.run(
    `UPDATE ux_agent_global_guardrails
     SET min_skill_version = ?, max_grant_ttl_days = ?, k_anonymity_floor = ?,
         fleet_max_open_draft_prs = ?, tier1_max_changed_lines = ?, tier1_max_changed_files = ?,
         repo_visibility = ?, global_path_denylist_json = ?, alert_config_json = ?,
         updated_by_user_id = ?, updated_at = ?
     WHERE id = 1`,
    [
      minSkillVersion,
      maxGrantTtlDays,
      kAnonymityFloor,
      fleetMaxOpenDraftPrs,
      tier1MaxChangedLines,
      tier1MaxChangedFiles,
      repoVisibility,
      JSON.stringify(globalPathDenylist),
      JSON.stringify(alertConfig),
      actor?.userId || '',
      now
    ]
  );

  const next = await getUxAgentGuardrails(db);
  await auditHuman(db, actor, {
    action: 'admin:ux_agents:update_guardrails',
    targetType: 'ux_agent_guardrails',
    targetId: '1',
    meta: {
      repoVisibility: next.repoVisibility,
      maxGrantTtlDays: next.maxGrantTtlDays,
      kAnonymityFloor: next.kAnonymityFloor,
      fleetMaxOpenDraftPrs: next.fleetMaxOpenDraftPrs
    }
  });
  return next;
}

/** @param {DbAdapter} db */
export async function setGlobalUxAgentPause(db, { paused, reason = '' }, actor) {
  await db.run('INSERT OR IGNORE INTO ux_agent_global_guardrails (id) VALUES (1)');
  const flag = paused ? 1 : 0;
  const cleanReason = String(reason || '').trim().slice(0, 300);
  const now = new Date().toISOString();
  await db.run(
    `UPDATE ux_agent_global_guardrails
     SET global_paused = ?, global_paused_reason = ?, global_paused_by_user_id = ?,
         global_paused_at = ?, updated_by_user_id = ?, updated_at = ?
     WHERE id = 1`,
    [flag, flag ? cleanReason : '', flag ? actor?.userId || '' : '', flag ? now : '', actor?.userId || '', now]
  );
  await auditHuman(db, actor, {
    action: flag ? 'admin:ux_agents:global_pause' : 'admin:ux_agents:global_resume',
    targetType: 'ux_agent_guardrails',
    targetId: '1',
    reason: cleanReason
  });
  return getUxAgentGuardrails(db);
}

function formatMatrixRow(row) {
  if (!row) return null;
  const nowMs = Date.now();
  const expMs = row.grant_expires_at ? Date.parse(row.grant_expires_at) : NaN;
  const expiresInDays = Number.isFinite(expMs) ? Math.ceil((expMs - nowMs) / 86_400_000) : null;
  return {
    id: row.id,
    slug: row.slug,
    displayName: row.display_name,
    agentType: row.agent_type,
    vendorOrRuntime: row.vendor_or_runtime,
    ownerUserId: row.owner_user_id,
    ownerEmail: row.owner_email || '',
    ownerName: row.owner_name || '',
    ownerActive: Number(row.owner_active) === 1,
    status: row.status,
    statusReason: row.status_reason || '',
    purpose: row.purpose || '',
    cfAccessClientId: row.cf_access_client_id || '',
    lastSkillVersion: row.last_skill_version || '',
    lastActiveAt: row.last_active_at || '',
    nextReviewAt: row.next_review_at || '',
    createdAt: row.created_at || '',
    grant: row.grant_id
      ? {
          id: row.grant_id,
          rolePreset: row.role_preset,
          environment: row.environment,
          scopes: parseJson(row.scopes_json, []),
          allowedRepos: parseJson(row.allowed_repos_json, []),
          pathAllowlist: parseJson(row.path_allowlist_json, []),
          pathDenylist: parseJson(row.path_denylist_json, []),
          allowedViews: parseJson(row.allowed_views_json, []),
          maxLookbackDays: Number(row.max_lookback_days || 30),
          kAnonymityMin: Number(row.k_anonymity_min || 10),
          queriesPerDay: Number(row.queries_per_day || 200),
          maxOpenPrs: Number(row.max_open_prs || 0),
          maxRfcsPerCycle: Number(row.max_rfcs_per_cycle || 0),
          expiresAt: row.grant_expires_at || '',
          expiresInDays
        }
      : null,
    liveSessionCount: Number(row.live_session_count || 0),
    openDraftPrCount: Number(row.open_draft_pr_count || 0),
    queriesToday: Number(row.queries_today || 0)
  };
}

/** @param {DbAdapter} db */
export async function listUxAgents(db, { q = '', status = 'all', role = 'all', env = 'all', limit = 100 } = {}) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 100));
  const where = [];
  const params = [];
  if (status && status !== 'all') {
    where.push('m.status = ?');
    params.push(status);
  }
  if (role && role !== 'all') {
    where.push('m.role_preset = ?');
    params.push(role);
  }
  if (env && env !== 'all') {
    where.push('m.environment = ?');
    params.push(env);
  }
  const needle = String(q || '').trim().toLowerCase();
  if (needle) {
    where.push(
      `(LOWER(m.slug) LIKE ? OR LOWER(m.display_name) LIKE ? OR LOWER(m.vendor_or_runtime) LIKE ? OR LOWER(COALESCE(u.email, '')) LIKE ?)`
    );
    const like = `%${needle}%`;
    params.push(like, like, like, like);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.all(
    `SELECT m.*, COALESCE(u.email, '') AS owner_email, COALESCE(u.name, '') AS owner_name
     FROM v_ux_agent_access_matrix m
     LEFT JOIN users u ON u.id = m.owner_user_id
     ${clause}
     ORDER BY
       CASE m.status
         WHEN 'paused_owner_departed' THEN 0
         WHEN 'active' THEN 1
         WHEN 'paused' THEN 2
         WHEN 'pending' THEN 3
         ELSE 4
       END,
       m.created_at DESC
     LIMIT ?`,
    [...params, safeLimit]
  );
  const agents = rows.map(formatMatrixRow);
  const guardrails = await getUxAgentGuardrails(db);
  const pendingReqRow = await db.get(
    "SELECT COUNT(*) AS cnt FROM ux_agent_access_requests WHERE status = 'pending'"
  );
  const reviewRow = await db.get('SELECT COUNT(*) AS cnt FROM v_ux_agent_recertification_queue');
  const clusterRow = await db.get("SELECT COUNT(*) AS cnt FROM ux_feedback_clusters WHERE status = 'open'");
  const sweepRow = await db
    .get(
      `SELECT COUNT(*) AS cnt, MAX(CASE WHEN released_at != '' THEN released_at ELSE acquired_at END) AS last_at
       FROM ux_agent_run_leases
       WHERE acquired_at >= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')`
    )
    .catch(() => null);
  const proposalCountRow = await db
    .get('SELECT COUNT(*) AS cnt FROM ux_agent_proposals')
    .catch(() => null);
  const summary = {
    totalAgents: agents.length,
    activeAgents: agents.filter((a) => a.status === 'active').length,
    liveSessions: guardrails.globalPaused ? 0 : agents.reduce((s, a) => s + a.liveSessionCount, 0),
    expiringSoon: agents.filter(
      (a) => a.status === 'active' && a.grant?.expiresInDays !== null && a.grant.expiresInDays <= 7
    ).length,
    openDraftPrs: agents.reduce((s, a) => s + a.openDraftPrCount, 0),
    fleetMaxOpenDraftPrs: guardrails.fleetMaxOpenDraftPrs,
    pendingRequests: Number(pendingReqRow?.cnt || 0),
    reviewCount: Number(reviewRow?.cnt || 0),
    openClusters: Number(clusterRow?.cnt || 0),
    recentSweeps30d: Number(sweepRow?.cnt || 0),
    lastSweepAt: String(sweepRow?.last_at || ''),
    totalProposals: Number(proposalCountRow?.cnt || 0)
  };
  return { agents, summary, guardrails };
}

/** @param {DbAdapter} db */
export async function getUxAgentMatrixCsv(db) {
  const { agents } = await listUxAgents(db, { limit: 200 });
  const flat = agents.map((a) => ({
    slug: a.slug,
    display_name: a.displayName,
    agent_type: a.agentType,
    runtime: a.vendorOrRuntime,
    owner_email: a.ownerEmail || a.ownerUserId,
    owner_active: a.ownerActive ? 'yes' : 'no',
    status: a.status,
    role_preset: a.grant?.rolePreset || '',
    environment: a.grant?.environment || '',
    scopes: (a.grant?.scopes || []).join(' '),
    open_draft_prs: a.openDraftPrCount,
    max_open_prs: a.grant?.maxOpenPrs ?? 0,
    queries_today: a.queriesToday,
    queries_per_day: a.grant?.queriesPerDay ?? 0,
    live_sessions: a.liveSessionCount,
    grant_expires_at: a.grant?.expiresAt || '',
    last_skill_version: a.lastSkillVersion,
    last_active_at: a.lastActiveAt
  }));
  return rowsToSafeCsv(flat, [
    'slug',
    'display_name',
    'agent_type',
    'runtime',
    'owner_email',
    'owner_active',
    'status',
    'role_preset',
    'environment',
    'scopes',
    'open_draft_prs',
    'max_open_prs',
    'queries_today',
    'queries_per_day',
    'live_sessions',
    'grant_expires_at',
    'last_skill_version',
    'last_active_at'
  ]);
}

/** @param {DbAdapter} db */
export async function getUxAgentRecertificationQueue(db) {
  const rows = await db.all(
    `SELECT q.*, COALESCE(u.email, '') AS owner_email, COALESCE(u.name, '') AS owner_name
     FROM v_ux_agent_recertification_queue q
     LEFT JOIN users u ON u.id = q.owner_user_id
     ORDER BY q.flag_owner_departed DESC, q.grant_expires_at ASC`
  );
  return rows.map((r) => ({
    ...formatMatrixRow(r),
    triggers: [
      ...(Number(r.flag_owner_departed) === 1 ? ['owner_departed'] : []),
      ...(Number(r.flag_expiring_soon) === 1 ? ['expiring_soon'] : []),
      ...(Number(r.flag_inactive_30d) === 1 ? ['inactive_30d'] : []),
      ...(Number(r.flag_review_due) === 1 ? ['review_due'] : [])
    ]
  }));
}

/** @param {DbAdapter} db */
export async function getUxAgentDetail(db, agentId) {
  const row = await db.get(
    `SELECT m.*, COALESCE(u.email, '') AS owner_email, COALESCE(u.name, '') AS owner_name
     FROM v_ux_agent_access_matrix m
     LEFT JOIN users u ON u.id = m.owner_user_id
     WHERE m.id = ? OR m.slug = ?
     LIMIT 1`,
    [agentId, agentId]
  );
  if (!row) throw makeErr('UX agent not found.', 404, 'NOT_FOUND');
  const agent = formatMatrixRow(row);

  const credentials = (
    await db.all(
      `SELECT id, label, auth_method, client_id, key_fingerprint, oidc_issuer,
              oidc_subject_pattern, jwks_uri, created_at, last_used_at, expires_at,
              revoked_at, revoke_reason
       FROM ux_agent_credentials
       WHERE agent_id = ?
       ORDER BY (revoked_at = '') DESC, created_at DESC`,
      [agent.id]
    )
  ).map((c) => ({
    id: c.id,
    label: c.label,
    authMethod: c.auth_method,
    clientId: c.client_id || '',
    keyFingerprint: c.key_fingerprint || '',
    oidcIssuer: c.oidc_issuer || '',
    oidcSubjectPattern: c.oidc_subject_pattern || '',
    jwksUri: c.jwks_uri || '',
    createdAt: c.created_at,
    lastUsedAt: c.last_used_at || '',
    expiresAt: c.expires_at,
    revoked: c.revoked_at !== '',
    revokedAt: c.revoked_at || '',
    revokeReason: c.revoke_reason || ''
  }));

  const sessions = (
    await db.all(
      `SELECT id, credential_id, ip_hash, cf_colo, client_version, skill_version,
              issued_at, last_seen_at, expires_at
       FROM ux_agent_sessions
       WHERE agent_id = ? AND revoked_at = '' AND expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       ORDER BY issued_at DESC
       LIMIT 50`,
      [agent.id]
    )
  ).map((s) => ({
    id: s.id,
    credentialId: s.credential_id,
    ipHash: s.ip_hash || '',
    cfColo: s.cf_colo || '',
    clientVersion: s.client_version || '',
    skillVersion: s.skill_version || '',
    issuedAt: s.issued_at,
    lastSeenAt: s.last_seen_at,
    expiresAt: s.expires_at
  }));

  const audit = (
    await db.all(
      `SELECT id, seq, actor_user_id, actor_email, actor_type, actor_role, action,
              target_type, target_id, reason, status, meta_json, row_count, cf_colo, created_at
       FROM admin_audit_log
       WHERE (actor_type = 'ux_agent' AND actor_user_id = ?)
          OR (target_type = 'ux_agent' AND target_id = ?)
       ORDER BY created_at DESC, seq DESC
       LIMIT 80`,
      [agent.id, agent.id]
    )
  ).map((a) => ({
    id: a.id,
    seq: Number(a.seq || 0),
    actorEmail: a.actor_email || a.actor_user_id,
    actorType: a.actor_type,
    action: a.action,
    reason: a.reason || '',
    status: a.status || 'ok',
    meta: parseJson(a.meta_json, {}),
    rowCount: Number(a.row_count || 0),
    cfColo: a.cf_colo || '',
    createdAt: a.created_at
  }));

  const proposals = (
    await db.all(
      `SELECT id, tier, repo, external_ref, external_url, branch_name, head_sha, title,
              cluster_ids_json, query_receipt_ids_json, priority_score, status,
              rejection_reason, post_ship_delta_7d_json, post_ship_delta_30d_json, created_at
       FROM ux_agent_proposals
       WHERE agent_id = ?
       ORDER BY created_at DESC
       LIMIT 50`,
      [agent.id]
    )
  ).map((p) => ({
    id: p.id,
    tier: p.tier,
    repo: p.repo,
    externalRef: p.external_ref,
    externalUrl: p.external_url,
    branchName: p.branch_name,
    headSha: p.head_sha,
    title: p.title,
    clusterIds: parseJson(p.cluster_ids_json, []),
    queryReceiptIds: parseJson(p.query_receipt_ids_json, []),
    priorityScore: Number(p.priority_score || 0),
    status: p.status,
    rejectionReason: p.rejection_reason || '',
    delta7d: parseJson(p.post_ship_delta_7d_json, {}),
    delta30d: parseJson(p.post_ship_delta_30d_json, {}),
    createdAt: p.created_at
  }));

  return scrubForbiddenAdminFields({ agent, credentials, sessions, audit, proposals });
}

function normalizeGrantSpec(input, guardrails) {
  const presetKey = Object.prototype.hasOwnProperty.call(UX_AGENT_ROLE_PRESETS, input?.rolePreset)
    ? input.rolePreset
    : 'analyst';
  const preset = UX_AGENT_ROLE_PRESETS[presetKey];
  const environment = VALID_ENVS.has(input?.environment) ? input.environment : 'staging';
  const rawScopes = Array.isArray(input?.scopes) ? input.scopes : [...preset.scopes];
  const scopes = rawScopes.filter((s, idx) => ALLOWED_UX_AGENT_SCOPES.includes(s) && rawScopes.indexOf(s) === idx);
  if (scopes.length === 0) throw makeErr('At least one valid UX agent scope is required.', 400, 'INVALID_SCOPES');

  const allowedRepos = cleanStringList(input?.allowedRepos ?? [DEFAULT_ALLOWED_REPO], { maxItems: 10 });
  const pathAllowlist = cleanStringList(
    input?.pathAllowlist ?? (scopes.includes('repo:draft_pr') ? [...SPRAYLAND_DEFAULT_PATH_ALLOWLIST] : []),
    { maxItems: 40 }
  );
  const pathDenylist = cleanStringList(input?.pathDenylist ?? [], { maxItems: 40 });
  const rawViews = Array.isArray(input?.allowedViews)
    ? input.allowedViews
    : [
        'ar_calibration_funnel',
        'ar_hud_friction',
        'ar_drift_hotspots',
        'land_engagement_analytics',
        'user_action_summary',
        'feature_adoption',
        'status_probe_health',
        'release_deltas'
      ];
  const allowedViews = rawViews.filter((v, idx) => ALLOWED_SPRAYLAND_VIEWS.includes(v) && rawViews.indexOf(v) === idx);

  const ttlDays = Math.max(
    1,
    Math.min(guardrails.maxGrantTtlDays, Math.round(Number(input?.ttlDays) || preset.defaultTtlDays))
  );
  const maxLookbackDays = Math.max(1, Math.min(90, Math.round(Number(input?.maxLookbackDays) || 30)));
  const kAnonymityMin = Math.max(guardrails.kAnonymityFloor, Math.min(100, Math.round(Number(input?.kAnonymityMin) || guardrails.kAnonymityFloor)));
  const queriesPerDay = Math.max(1, Math.min(2000, Math.round(Number(input?.queriesPerDay) || preset.queriesPerDay)));
  const requestedPrs = input?.maxOpenPrs !== undefined ? Math.round(Number(input.maxOpenPrs)) : preset.maxOpenPrs;
  const maxOpenPrs = scopes.includes('repo:draft_pr')
    ? Math.max(1, Math.min(10, Math.max(1, Number.isFinite(requestedPrs) ? requestedPrs : 1)))
    : 0;
  const maxRfcsPerCycle = scopes.includes('proposals:write')
    ? Math.max(1, Math.min(10, Math.round(Number(input?.maxRfcsPerCycle) || preset.maxRfcsPerCycle || 2)))
    : 0;

  if (scopes.includes('repo:draft_pr') && (allowedRepos.length === 0 || pathAllowlist.length === 0)) {
    throw makeErr('repo:draft_pr requires at least one allowed repo and one UI path allowlist glob.', 400, 'MISSING_PATH_POLICY');
  }

  return {
    rolePreset: presetKey,
    environment,
    scopes,
    allowedRepos,
    pathAllowlist,
    pathDenylist,
    allowedViews,
    ttlDays,
    maxLookbackDays,
    kAnonymityMin,
    queriesPerDay,
    maxOpenPrs,
    maxRfcsPerCycle
  };
}

async function buildCredentialRecord(agentId, slug, payload, ttlDays, actorUserId, nowMs) {
  const authMethod = VALID_AUTH_METHODS.has(payload?.authMethod) ? payload.authMethod : 'cf_service_token';
  const label = String(payload?.credentialLabel || `${authMethod}-primary`).trim().slice(0, 60);
  if (label.length < 2) throw makeErr('Credential label must be at least 2 characters.', 400);
  const id = `uxcr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const createdAt = new Date(nowMs).toISOString();
  const expiresAt = addDaysIso(nowMs, ttlDays);

  let clientId = null;
  let keyFingerprint = '';
  let oidcIssuer = '';
  let oidcSubjectPattern = '';
  let publicKeyJwk = '';
  let jwksUri = '';
  let secretHash = '';
  let oneTimeSecret = null;

  if (authMethod === 'cf_service_token') {
    clientId = String(payload?.cfAccessClientId || payload?.clientId || '').trim();
    if (!clientId) throw makeErr('cfAccessClientId (Cloudflare Access Client ID) is required.', 400);
  } else if (authMethod === 'oidc_federation') {
    oidcIssuer = normalizeOidcIssuer(payload?.oidcIssuer || 'https://token.actions.githubusercontent.com');
    oidcSubjectPattern = String(payload?.oidcSubjectPattern || '').trim();
    jwksUri = String(payload?.jwksUri || '').trim();
    if (!oidcIssuer || !oidcSubjectPattern) {
      throw makeErr('Valid public HTTPS oidcIssuer and oidcSubjectPattern are required for OIDC federation.', 400);
    }
    if (jwksUri && !isSafeHttpsUrl(jwksUri)) {
      throw makeErr('jwksUri must be a public HTTPS URL.', 400);
    }
  } else if (authMethod === 'private_key_jwt') {
    clientId =
      String(payload?.clientId || '').trim() ||
      `uxjwt_${slug}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
    jwksUri = String(payload?.jwksUri || '').trim();
    publicKeyJwk = String(payload?.publicKeyJwk || '').trim();
    keyFingerprint = String(payload?.keyFingerprint || '').trim();
    if ((!jwksUri && !publicKeyJwk) || !keyFingerprint) {
      throw makeErr('keyFingerprint and either jwksUri or publicKeyJwk are required.', 400);
    }
    if (jwksUri && !isSafeHttpsUrl(jwksUri)) {
      throw makeErr('jwksUri must be a public HTTPS URL.', 400);
    }
    if (publicKeyJwk) {
      const parsed = parseJson(publicKeyJwk, null);
      if (!parsed || typeof parsed !== 'object' || parsed.d) {
        throw makeErr('publicKeyJwk must be valid public JWK JSON with no private "d" parameter.', 400);
      }
    }
  } else if (authMethod === 'oauth_device') {
    clientId = `uxcli_${slug}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
  } else if (authMethod === 'hashed_secret') {
    clientId = `uxcli_${slug}_${crypto.randomUUID().replace(/-/g, '').slice(0, 8)}`;
    oneTimeSecret = generateOpaqueToken('uxsec', 28);
    secretHash = await hashCredentialSecret(oneTimeSecret);
  }

  return {
    row: {
      id,
      agentId,
      label,
      authMethod,
      clientId,
      keyFingerprint,
      oidcIssuer,
      oidcSubjectPattern,
      publicKeyJwk,
      jwksUri,
      secretHash,
      createdByUserId: actorUserId,
      createdAt,
      expiresAt
    },
    handoff: {
      credentialId: id,
      authMethod,
      clientId,
      oneTimeSecret, // Returned ONCE in the provisioning response, never persisted or readable again
      expiresAt
    }
  };
}

/** @param {DbAdapter} db */
export async function registerUxAgent(db, payload, actor) {
  const slug = String(payload?.slug || '').trim().toLowerCase();
  if (!SLUG_RE.test(slug)) {
    throw makeErr('Slug must be 3–48 lowercase alphanumeric characters or hyphens.', 400, 'INVALID_SLUG');
  }
  const displayName = String(payload?.displayName || '').trim();
  if (displayName.length < 2 || displayName.length > 80) {
    throw makeErr('Display name must be 2–80 characters.', 400, 'INVALID_NAME');
  }
  const agentType = VALID_AGENT_TYPES.has(payload?.agentType) ? payload.agentType : 'ci';
  const vendorOrRuntime = String(payload?.vendorOrRuntime || 'mcp-client').trim().slice(0, 100);
  const purpose = String(payload?.purpose || '').trim();
  if (purpose.length < 10 || purpose.length > 1000) {
    throw makeErr('Purpose must be 10–1000 characters.', 400, 'INVALID_PURPOSE');
  }

  const ownerUserId = String(payload?.ownerUserId || actor?.userId || '').trim();
  const ownerRow = ownerUserId
    ? await db.get('SELECT id, email FROM users WHERE id = ? OR LOWER(email) = ? LIMIT 1', [
        ownerUserId,
        ownerUserId.toLowerCase()
      ])
    : null;
  if (!ownerRow) throw makeErr('Accountable human owner was not found in users.', 400, 'OWNER_NOT_FOUND');

  const existing = await db.get('SELECT id FROM ux_agent_principals WHERE slug = ?', [slug]);
  if (existing) throw makeErr(`Agent slug "${slug}" already exists.`, 409, 'SLUG_EXISTS');

  const guardrails = await getUxAgentGuardrails(db);
  const grant = normalizeGrantSpec(payload, guardrails);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const agentId = `uxag_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const grantId = `uxgr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const cred = await buildCredentialRecord(agentId, slug, payload, grant.ttlDays, actor?.userId || ownerRow.id, nowMs);

  await db.run(
    `INSERT INTO ux_agent_principals (
       id, slug, display_name, agent_type, vendor_or_runtime, owner_user_id, owner_active,
       status, status_reason, purpose, cf_access_client_id, next_review_at,
       created_by_user_id, created_at, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, 1, 'active', '', ?, ?, ?, ?, ?, ?)`,
    [
      agentId,
      slug,
      displayName,
      agentType,
      vendorOrRuntime,
      ownerRow.id,
      purpose,
      cred.row.authMethod === 'cf_service_token' ? cred.row.clientId || '' : '',
      addDaysIso(nowMs, Math.min(30, grant.ttlDays)),
      actor?.userId || ownerRow.id,
      nowIso,
      nowIso
    ]
  );

  await db.run(
    `INSERT INTO ux_agent_grants (
       id, agent_id, role_preset, environment, scopes_json, allowed_repos_json,
       path_allowlist_json, path_denylist_json, allowed_views_json, max_lookback_days,
       k_anonymity_min, allow_raw_attach, queries_per_day, max_open_prs, max_rfcs_per_cycle,
       granted_by_user_id, step_up_id, granted_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    [
      grantId,
      agentId,
      grant.rolePreset,
      grant.environment,
      JSON.stringify(grant.scopes),
      JSON.stringify(grant.allowedRepos),
      JSON.stringify(grant.pathAllowlist),
      JSON.stringify(grant.pathDenylist),
      JSON.stringify(grant.allowedViews),
      grant.maxLookbackDays,
      grant.kAnonymityMin,
      grant.queriesPerDay,
      grant.maxOpenPrs,
      grant.maxRfcsPerCycle,
      actor?.userId || ownerRow.id,
      actor?.stepUpId || '',
      nowIso,
      addDaysIso(nowMs, grant.ttlDays)
    ]
  );

  await db.run(
    `INSERT INTO ux_agent_credentials (
       id, agent_id, label, auth_method, client_id, key_fingerprint, oidc_issuer,
       oidc_subject_pattern, public_key_jwk, jwks_uri, secret_hash, created_by_user_id,
       created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cred.row.id,
      cred.row.agentId,
      cred.row.label,
      cred.row.authMethod,
      cred.row.clientId,
      cred.row.keyFingerprint,
      cred.row.oidcIssuer,
      cred.row.oidcSubjectPattern,
      cred.row.publicKeyJwk,
      cred.row.jwksUri,
      cred.row.secretHash,
      cred.row.createdByUserId,
      cred.row.createdAt,
      cred.row.expiresAt
    ]
  );

  await auditHuman(db, actor, {
    action: 'admin:ux_agents:register',
    targetType: 'ux_agent',
    targetId: agentId,
    meta: {
      slug,
      owner: ownerRow.email || ownerRow.id,
      rolePreset: grant.rolePreset,
      environment: grant.environment,
      authMethod: cred.row.authMethod,
      scopes: grant.scopes,
      ttlDays: grant.ttlDays
    }
  });

  const detail = await getUxAgentDetail(db, agentId);
  return { ...detail, credentialHandoff: cred.handoff };
}

/** @param {DbAdapter} db */
export async function updateUxAgentGrant(db, agentId, patch, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  if (detail.agent.status === 'revoked') {
    throw makeErr('Cannot modify grants for a revoked agent.', 409, 'ALREADY_REVOKED');
  }
  const guardrails = await getUxAgentGuardrails(db);
  const merged = {
    rolePreset: patch?.rolePreset ?? detail.agent.grant?.rolePreset ?? 'analyst',
    environment: patch?.environment ?? detail.agent.grant?.environment ?? 'staging',
    scopes: patch?.scopes ?? detail.agent.grant?.scopes,
    allowedRepos: patch?.allowedRepos ?? detail.agent.grant?.allowedRepos,
    pathAllowlist: patch?.pathAllowlist ?? detail.agent.grant?.pathAllowlist,
    pathDenylist: patch?.pathDenylist ?? detail.agent.grant?.pathDenylist,
    allowedViews: patch?.allowedViews ?? detail.agent.grant?.allowedViews,
    ttlDays: patch?.ttlDays ?? Math.max(1, detail.agent.grant?.expiresInDays || 30),
    maxLookbackDays: patch?.maxLookbackDays ?? detail.agent.grant?.maxLookbackDays,
    kAnonymityMin: patch?.kAnonymityMin ?? detail.agent.grant?.kAnonymityMin,
    queriesPerDay: patch?.queriesPerDay ?? detail.agent.grant?.queriesPerDay,
    maxOpenPrs: patch?.maxOpenPrs ?? detail.agent.grant?.maxOpenPrs,
    maxRfcsPerCycle: patch?.maxRfcsPerCycle ?? detail.agent.grant?.maxRfcsPerCycle
  };
  const next = normalizeGrantSpec(merged, guardrails);
  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const newGrantId = `uxgr_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;

  await db.run(
    `UPDATE ux_agent_grants
     SET revoked_at = ?, revoked_by_user_id = ?, revoke_reason = 'superseded_by_update'
     WHERE agent_id = ? AND revoked_at = ''`,
    [nowIso, actor?.userId || '', detail.agent.id]
  );
  await db.run(
    `INSERT INTO ux_agent_grants (
       id, agent_id, role_preset, environment, scopes_json, allowed_repos_json,
       path_allowlist_json, path_denylist_json, allowed_views_json, max_lookback_days,
       k_anonymity_min, allow_raw_attach, queries_per_day, max_open_prs, max_rfcs_per_cycle,
       granted_by_user_id, step_up_id, granted_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, ?, ?, ?, ?, ?, ?, ?)`,
    [
      newGrantId,
      detail.agent.id,
      next.rolePreset,
      next.environment,
      JSON.stringify(next.scopes),
      JSON.stringify(next.allowedRepos),
      JSON.stringify(next.pathAllowlist),
      JSON.stringify(next.pathDenylist),
      JSON.stringify(next.allowedViews),
      next.maxLookbackDays,
      next.kAnonymityMin,
      next.queriesPerDay,
      next.maxOpenPrs,
      next.maxRfcsPerCycle,
      actor?.userId || '',
      actor?.stepUpId || '',
      nowIso,
      addDaysIso(nowMs, next.ttlDays)
    ]
  );
  await db.run('UPDATE ux_agent_principals SET next_review_at = ?, updated_at = ? WHERE id = ?', [
    addDaysIso(nowMs, Math.min(30, next.ttlDays)),
    nowIso,
    detail.agent.id
  ]);

  await auditHuman(db, actor, {
    action: 'admin:ux_agents:update_grant',
    targetType: 'ux_agent',
    targetId: detail.agent.id,
    reason: String(patch?.reason || '').slice(0, 240),
    meta: {
      rolePreset: next.rolePreset,
      environment: next.environment,
      scopes: next.scopes,
      ttlDays: next.ttlDays,
      maxOpenPrs: next.maxOpenPrs
    }
  });
  return getUxAgentDetail(db, detail.agent.id);
}

/** @param {DbAdapter} db */
export async function setUxAgentStatus(db, agentId, { status, reason = '', closeDraftPrs = false }, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  const target = detail.agent;
  const nowIso = new Date().toISOString();
  const cleanReason = String(reason || '').trim().slice(0, 300);

  if (status === 'paused') {
    if (target.status === 'revoked') throw makeErr('Revoked agents cannot be paused.', 409);
    await db.run(
      "UPDATE ux_agent_principals SET status = 'paused', status_reason = ?, updated_at = ? WHERE id = ?",
      [cleanReason || 'Paused by admin.', nowIso, target.id]
    );
    await auditHuman(db, actor, {
      action: 'admin:ux_agents:pause',
      targetType: 'ux_agent',
      targetId: target.id,
      reason: cleanReason
    });
  } else if (status === 'active') {
    if (target.status === 'revoked') throw makeErr('Revoked agents cannot be resumed; register a new identity.', 409);
    if (!target.ownerActive) throw makeErr('Reassign an active human owner before resuming.', 409, 'OWNER_INACTIVE');
    await db.run(
      "UPDATE ux_agent_principals SET status = 'active', status_reason = '', updated_at = ? WHERE id = ?",
      [nowIso, target.id]
    );
    await auditHuman(db, actor, {
      action: 'admin:ux_agents:resume',
      targetType: 'ux_agent',
      targetId: target.id,
      reason: cleanReason
    });
  } else if (status === 'revoked') {
    const revReason = cleanReason || 'Revoked immediately by admin.';
    await db.run(
      "UPDATE ux_agent_principals SET status = 'revoked', status_reason = ?, updated_at = ? WHERE id = ?",
      [revReason, nowIso, target.id]
    );
    await db.run(
      "UPDATE ux_agent_grants SET revoked_at = ?, revoked_by_user_id = ?, revoke_reason = ? WHERE agent_id = ? AND revoked_at = ''",
      [nowIso, actor?.userId || '', revReason, target.id]
    );
    const credRes = await db.run(
      "UPDATE ux_agent_credentials SET revoked_at = ?, revoked_by_user_id = ?, revoke_reason = ? WHERE agent_id = ? AND revoked_at = ''",
      [nowIso, actor?.userId || '', revReason, target.id]
    );
    const sessRes = await db.run(
      "UPDATE ux_agent_sessions SET revoked_at = ?, revoked_by_user_id = ? WHERE agent_id = ? AND revoked_at = ''",
      [nowIso, actor?.userId || '', target.id]
    );
    await db.run("UPDATE ux_agent_cluster_claims SET released_at = ? WHERE agent_id = ? AND released_at = ''", [
      nowIso,
      target.id
    ]);
    await db.run(
      "UPDATE ux_agent_run_leases SET released_at = ?, outcome = 'revoked' WHERE agent_id = ? AND released_at = ''",
      [nowIso, target.id]
    );
    if (closeDraftPrs) {
      await db.run(
        `UPDATE ux_agent_proposals
         SET status = 'rejected', rejection_reason = 'too_risky', rejection_note = ?, decided_at = ?
         WHERE agent_id = ? AND status IN ('draft', 'ci_failed', 'in_review')`,
        [`Closed upon agent revocation: ${revReason}`, nowIso, target.id]
      );
    }
    await auditHuman(db, actor, {
      action: 'admin:ux_agents:revoke',
      targetType: 'ux_agent',
      targetId: target.id,
      reason: revReason,
      meta: {
        revokedCredentials: Number(credRes?.meta?.changes ?? credRes?.changes ?? 0),
        revokedSessions: Number(sessRes?.meta?.changes ?? sessRes?.changes ?? 0),
        markedOpenProposalsRejected: Boolean(closeDraftPrs)
      }
    });
  } else {
    throw makeErr('Status must be active, paused, or revoked.', 400);
  }
  return getUxAgentDetail(db, target.id);
}

/** @param {DbAdapter} db */
export async function transferUxAgentOwner(db, agentId, { ownerUserId }, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  const ident = String(ownerUserId || '').trim();
  const ownerRow = ident
    ? await db.get('SELECT id, email FROM users WHERE id = ? OR LOWER(email) = ? LIMIT 1', [
        ident,
        ident.toLowerCase()
      ])
    : null;
  if (!ownerRow) throw makeErr('Target human owner not found in users.', 404, 'OWNER_NOT_FOUND');
  const nowIso = new Date().toISOString();
  const nextStatus = detail.agent.status === 'paused_owner_departed' ? 'paused' : detail.agent.status;
  const nextReason =
    detail.agent.status === 'paused_owner_departed'
      ? `Owner reassigned to ${ownerRow.email || ownerRow.id}; review scopes before resuming.`
      : detail.agent.statusReason;

  await db.run(
    'UPDATE ux_agent_principals SET owner_user_id = ?, owner_active = 1, status = ?, status_reason = ?, updated_at = ? WHERE id = ?',
    [ownerRow.id, nextStatus, nextReason, nowIso, detail.agent.id]
  );
  await auditHuman(db, actor, {
    action: 'admin:ux_agents:transfer_owner',
    targetType: 'ux_agent',
    targetId: detail.agent.id,
    meta: { fromOwner: detail.agent.ownerUserId, toOwner: ownerRow.email || ownerRow.id }
  });
  return getUxAgentDetail(db, detail.agent.id);
}

/** @param {DbAdapter} db */
export async function addUxAgentCredential(db, agentId, payload, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  if (detail.agent.status === 'revoked') throw makeErr('Cannot add credentials to a revoked agent.', 409);
  const guardrails = await getUxAgentGuardrails(db);
  const ttlDays = Math.max(1, Math.min(guardrails.maxGrantTtlDays, Math.round(Number(payload?.ttlDays) || 60)));
  const cred = await buildCredentialRecord(detail.agent.id, detail.agent.slug, payload, ttlDays, actor?.userId || '', Date.now());
  await db.run(
    `INSERT INTO ux_agent_credentials (
       id, agent_id, label, auth_method, client_id, key_fingerprint, oidc_issuer,
       oidc_subject_pattern, public_key_jwk, jwks_uri, secret_hash, created_by_user_id,
       created_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      cred.row.id,
      cred.row.agentId,
      cred.row.label,
      cred.row.authMethod,
      cred.row.clientId,
      cred.row.keyFingerprint,
      cred.row.oidcIssuer,
      cred.row.oidcSubjectPattern,
      cred.row.publicKeyJwk,
      cred.row.jwksUri,
      cred.row.secretHash,
      cred.row.createdByUserId,
      cred.row.createdAt,
      cred.row.expiresAt
    ]
  );
  await auditHuman(db, actor, {
    action: 'admin:ux_agents:add_credential',
    targetType: 'ux_agent',
    targetId: detail.agent.id,
    meta: { credentialId: cred.row.id, authMethod: cred.row.authMethod, label: cred.row.label }
  });
  return { ...(await getUxAgentDetail(db, detail.agent.id)), credentialHandoff: cred.handoff };
}

/** @param {DbAdapter} db */
export async function revokeUxAgentCredential(db, agentId, credId, reason, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  const nowIso = new Date().toISOString();
  const cleanReason = String(reason || 'Rotated or revoked by admin.').slice(0, 240);
  await db.run(
    "UPDATE ux_agent_credentials SET revoked_at = ?, revoked_by_user_id = ?, revoke_reason = ? WHERE id = ? AND agent_id = ? AND revoked_at = ''",
    [nowIso, actor?.userId || '', cleanReason, credId, detail.agent.id]
  );
  await db.run(
    "UPDATE ux_agent_sessions SET revoked_at = ?, revoked_by_user_id = ? WHERE credential_id = ? AND agent_id = ? AND revoked_at = ''",
    [nowIso, actor?.userId || '', credId, detail.agent.id]
  );
  await auditHuman(db, actor, {
    action: 'admin:ux_agents:revoke_credential',
    targetType: 'ux_agent',
    targetId: detail.agent.id,
    reason: cleanReason,
    meta: { credentialId: credId }
  });
  return getUxAgentDetail(db, detail.agent.id);
}

/** @param {DbAdapter} db */
export async function terminateUxAgentSession(db, agentId, sessionId, actor) {
  const detail = await getUxAgentDetail(db, agentId);
  const nowIso = new Date().toISOString();
  if (sessionId === '*') {
    await db.run(
      "UPDATE ux_agent_sessions SET revoked_at = ?, revoked_by_user_id = ? WHERE agent_id = ? AND revoked_at = ''",
      [nowIso, actor?.userId || '', detail.agent.id]
    );
  } else {
    await db.run(
      "UPDATE ux_agent_sessions SET revoked_at = ?, revoked_by_user_id = ? WHERE id = ? AND agent_id = ? AND revoked_at = ''",
      [nowIso, actor?.userId || '', sessionId, detail.agent.id]
    );
  }
  await auditHuman(db, actor, {
    action: 'admin:ux_agents:terminate_session',
    targetType: 'ux_agent',
    targetId: detail.agent.id,
    meta: { sessionId }
  });
  return getUxAgentDetail(db, detail.agent.id);
}

/**
 * Exchanges verified Cloudflare Access Service Token identity or PBKDF2 `client_credentials`
 * for an isolated, short-lived (`<= 900s`) `ux_agent+jwt` recorded in `ux_agent_sessions`.
 *
 * @param {DbAdapter} db
 */
export async function exchangeUxAgentToken(
  db,
  {
    grantType = 'client_credentials',
    clientId = '',
    clientSecret = '',
    agentSlug = '',
    assertion = '',
    clientAssertion = '',
    clientAssertionType = '',
    oidcAllowedIssuers = null,
    expectedAudience = [UX_AGENT_JWT_AUD, `https://${UX_AGENT_JWT_AUD}`],
    fetchImpl = globalThis.fetch,
    verifiedCfAccessClientId = '',
    clientVersion = '',
    skillVersion = '',
    ipHash = '',
    cfColo = '',
    jwtSecret = ''
  }
) {
  if (!jwtSecret || String(jwtSecret).length < 24) {
    throw makeErr('UX_AGENT_JWT_SECRET is not configured.', 503, 'UX_AGENT_AUTH_NOT_CONFIGURED');
  }
  const guardrails = await getUxAgentGuardrails(db);
  if (guardrails.globalPaused) {
    throw makeErr('Fleet-wide UX agent pause is active.', 403, 'GLOBAL_PAUSE');
  }
  const nowMs = Date.now();
  const nowSec = Math.floor(nowMs / 1000);
  const nowIso = new Date(nowMs).toISOString();

  const consumeAssertionJti = async (agentId, rawJti, expSec) => {
    const cleanJti = String(rawJti || '').trim();
    if (!cleanJti) return;
    const jtiHash = await sha256Hex(`${agentId}:${cleanJti}`);
    const expIso = new Date(Math.max(nowSec + 60, Number(expSec) || nowSec + 600) * 1000).toISOString();
    const ins = await db.run(
      'INSERT OR IGNORE INTO ux_agent_used_assertions (jti_hash, agent_id, expires_at, used_at) VALUES (?, ?, ?, ?)',
      [jtiHash, agentId, expIso, nowIso]
    );
    const changes = Number(ins?.meta?.changes ?? ins?.changes ?? 0);
    if (changes < 1) {
      throw makeErr('JWT assertion jti has already been redeemed (replay rejected).', 401, 'ASSERTION_REPLAY');
    }
  };

  const isRfc7523JwtBearer =
    grantType === 'private_key_jwt' ||
    (grantType === 'client_credentials' &&
      clientAssertionType === 'urn:ietf:params:oauth:client-assertion-type:jwt-bearer');
  const isOidcExchange =
    grantType === 'oidc_federation' ||
    grantType === 'urn:ietf:params:oauth:grant-type:token-exchange';

  let credRow = null;
  let effectiveAccessMode = grantType;
  if (grantType === 'cf_service_token') {
    const cleanId = String(verifiedCfAccessClientId || '').trim();
    if (!cleanId) throw makeErr('Verified Cloudflare Access Service Token header required.', 401, 'CF_ACCESS_REQUIRED');
    credRow = await db.get(
      "SELECT * FROM ux_agent_credentials WHERE auth_method = 'cf_service_token' AND client_id = ? AND revoked_at = '' LIMIT 1",
      [cleanId]
    );
  } else if (isRfc7523JwtBearer) {
    effectiveAccessMode = 'private_key_jwt';
    const rawJwt = String(clientAssertion || assertion || '').trim();
    const ident = String(clientId || agentSlug || '').trim();
    if (!rawJwt || !ident) {
      throw makeErr('client_assertion (or assertion) and client_id (or agent_slug) are required.', 400, 'INVALID_REQUEST');
    }
    const candidates = await db.all(
      `SELECT c.*, p.slug AS agent_slug
       FROM ux_agent_credentials c
       JOIN ux_agent_principals p ON p.id = c.agent_id
       WHERE c.auth_method = 'private_key_jwt'
         AND c.revoked_at = ''
         AND c.expires_at > ?
         AND (c.client_id = ? OR p.slug = ?)`,
      [nowIso, ident, ident.toLowerCase()]
    );
    let lastErr = '';
    for (const cand of candidates) {
      try {
        const expectedIdent = cand.client_id === ident ? cand.client_id : cand.agent_slug;
        const { payload } = await verifyAsymmetricJwt(rawJwt, {
          expectedAudience,
          expectedIssuer: expectedIdent,
          publicKeyJwk: cand.public_key_jwk,
          jwksUri: cand.jwks_uri,
          maxLifetimeSec: 600,
          requireJti: true,
          fetchImpl,
          nowSec
        });
        if (String(payload?.sub || '') !== expectedIdent) {
          throw new Error('private_key_jwt sub must match iss/client_id.');
        }
        await consumeAssertionJti(cand.agent_id, payload.jti, payload.exp);
        credRow = cand;
        break;
      } catch (err) {
        if (err?.code === 'ASSERTION_REPLAY') throw err;
        lastErr = err?.message || 'Verification failed.';
      }
    }
    if (!credRow && lastErr) {
      throw makeErr(`private_key_jwt rejected: ${lastErr}`, 401, 'INVALID_ASSERTION');
    }
  } else if (isOidcExchange) {
    effectiveAccessMode = 'oidc_federation';
    const rawJwt = String(assertion || clientAssertion || '').trim();
    if (!rawJwt) throw makeErr('OIDC assertion (or subject_token) is required.', 400, 'INVALID_REQUEST');
    const allowlist = Array.isArray(oidcAllowedIssuers) && oidcAllowedIssuers.length > 0
      ? oidcAllowedIssuers
      : [...DEFAULT_OIDC_ALLOWED_ISSUERS];
    const cleanSlug = String(agentSlug || '').trim().toLowerCase();
    const candidates = cleanSlug
      ? await db.all(
          `SELECT c.*
           FROM ux_agent_credentials c
           JOIN ux_agent_principals p ON p.id = c.agent_id
           WHERE c.auth_method = 'oidc_federation'
             AND c.revoked_at = ''
             AND c.expires_at > ?
             AND p.slug = ?`,
          [nowIso, cleanSlug]
        )
      : await db.all(
          `SELECT c.*
           FROM ux_agent_credentials c
           WHERE c.auth_method = 'oidc_federation'
             AND c.revoked_at = ''
             AND c.expires_at > ?
           LIMIT 50`,
          [nowIso]
        );
    let lastErr = '';
    for (const cand of candidates) {
      try {
        const { payload } = await verifyAsymmetricJwt(rawJwt, {
          expectedAudience,
          allowedIssuers: allowlist,
          expectedIssuer: cand.oidc_issuer,
          jwksUri: cand.jwks_uri,
          discoveryIssuer: cand.oidc_issuer,
          maxLifetimeSec: 900,
          requireJti: false,
          fetchImpl,
          nowSec
        });
        if (!oidcSubjectMatches(cand.oidc_subject_pattern, payload?.sub)) {
          continue;
        }
        if (payload?.jti) {
          await consumeAssertionJti(cand.agent_id, payload.jti, payload.exp);
        }
        credRow = cand;
        break;
      } catch (err) {
        if (err?.code === 'ASSERTION_REPLAY') throw err;
        lastErr = err?.message || 'OIDC verification failed.';
      }
    }
    if (!credRow) {
      throw makeErr(lastErr ? `OIDC federation rejected: ${lastErr}` : 'No matching active OIDC trust rule for assertion subject.', 401, 'INVALID_ASSERTION');
    }
  } else if (grantType === 'client_credentials') {
    const cleanId = String(clientId || '').trim();
    const cleanSecret = String(clientSecret || '');
    if (!cleanId || !cleanSecret) throw makeErr('client_id and client_secret are required.', 400, 'INVALID_REQUEST');
    const candidate = await db.get(
      "SELECT * FROM ux_agent_credentials WHERE auth_method = 'hashed_secret' AND client_id = ? AND revoked_at = '' LIMIT 1",
      [cleanId]
    );
    if (candidate && (await verifyCredentialSecret(cleanSecret, candidate.secret_hash))) {
      credRow = candidate;
    }
  } else {
    throw makeErr(
      `grant_type "${grantType}" is unsupported (use "cf_service_token", "oidc_federation", "private_key_jwt", or "client_credentials").`,
      501,
      'UNSUPPORTED_GRANT_TYPE'
    );
  }

  if (!credRow || credRow.expires_at <= nowIso) {
    throw makeErr('Invalid, revoked, or expired agent credential.', 401, 'INVALID_CLIENT');
  }
  const agent = await db.get('SELECT * FROM ux_agent_principals WHERE id = ?', [credRow.agent_id]);
  if (!agent || agent.status !== 'active' || Number(agent.owner_active) !== 1) {
    throw makeErr('UX agent identity is not active or owner is inactive.', 403, 'AGENT_INACTIVE');
  }
  const grant = await db.get(
    "SELECT * FROM ux_agent_grants WHERE agent_id = ? AND revoked_at = '' AND expires_at > ? LIMIT 1",
    [agent.id, nowIso]
  );
  if (!grant) throw makeErr('UX agent has no active non-expired grant.', 403, 'GRANT_EXPIRED');

  const ttlSec = Math.max(60, Math.min(UX_AGENT_MAX_TOKEN_TTL_SEC, guardrails.maxAccessTokenTtlSec));
  const sessionId = `uxse_${crypto.randomUUID().replace(/-/g, '').slice(0, 20)}`;
  const jti = crypto.randomUUID().replace(/-/g, '');
  const expIso = new Date((nowSec + ttlSec) * 1000).toISOString();

  await db.run(
    `INSERT INTO ux_agent_sessions (
       id, agent_id, credential_id, jti, ip_hash, cf_colo, client_version, skill_version,
       issued_at, last_seen_at, expires_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    [
      sessionId,
      agent.id,
      credRow.id,
      jti,
      ipHash,
      cfColo,
      String(clientVersion || '').slice(0, 64),
      String(skillVersion || '').slice(0, 24),
      nowIso,
      nowIso,
      expIso
    ]
  );
  await db.run('UPDATE ux_agent_credentials SET last_used_at = ? WHERE id = ?', [nowIso, credRow.id]);
  await db.run(
    `UPDATE ux_agent_principals SET last_active_at = ?, last_skill_version = CASE WHEN ? != '' THEN ? ELSE last_skill_version END WHERE id = ?`,
    [nowIso, String(skillVersion || '').slice(0, 24), String(skillVersion || '').slice(0, 24), agent.id]
  );

  const accessToken = await signUxAgentJwt(
    { sub: agent.id, sid: sessionId, cid: credRow.id, jti, slug: agent.slug },
    jwtSecret,
    ttlSec,
    nowSec
  );

  await recordAdminAuditEvent(db, {
    actorUserId: agent.id,
    actorEmail: agent.slug,
    actorType: 'ux_agent',
    actorRole: grant.role_preset,
    accessMode: effectiveAccessMode,
    action: 'ux_agent:login',
    targetType: 'ux_agent',
    targetId: agent.id,
    status: 'ok',
    ipHash,
    cfColo,
    meta: { sessionId, credentialId: credRow.id, ttlSec }
  }).catch(() => null);

  return {
    access_token: accessToken,
    token_type: 'Bearer',
    expires_in: ttlSec,
    session_id: sessionId,
    agent_slug: agent.slug,
    scopes: parseJson(grant.scopes_json, [])
  };
}

/** @param {DbAdapter} db */
export async function listUxAgentRequests(db, { status = 'pending' } = {}) {
  const clause = status && status !== 'all' ? 'WHERE r.status = ?' : '';
  const params = status && status !== 'all' ? [status] : [];
  const rows = await db.all(
    `SELECT r.*, COALESCE(u.email, '') AS requester_email
     FROM ux_agent_access_requests r
     LEFT JOIN users u ON u.id = r.requested_by_user_id
     ${clause}
     ORDER BY r.created_at DESC
     LIMIT 60`,
    params
  );
  return rows.map((r) => ({
    id: r.id,
    requestedByUserId: r.requested_by_user_id,
    requesterEmail: r.requester_email || r.requested_by_user_id,
    targetAgentId: r.target_agent_id || null,
    proposedSlug: r.proposed_slug || '',
    proposedDisplayName: r.proposed_display_name || '',
    requestedGrant: parseJson(r.requested_grant_json, {}),
    justification: r.justification,
    status: r.status,
    reviewedByUserId: r.reviewed_by_user_id || '',
    reviewNote: r.review_note || '',
    createdAt: r.created_at,
    reviewedAt: r.reviewed_at || ''
  }));
}

/** @param {DbAdapter} db */
export async function reviewUxAgentRequest(db, requestId, { decision, note = '', ttlDays, maxOpenPrs }, actor) {
  const req = await db.get('SELECT * FROM ux_agent_access_requests WHERE id = ?', [requestId]);
  if (!req) throw makeErr('Access request not found.', 404, 'NOT_FOUND');
  if (req.status !== 'pending') throw makeErr(`Request already ${req.status}.`, 409);
  const nowIso = new Date().toISOString();
  const cleanNote = String(note || '').trim().slice(0, 400);

  if (decision === 'deny') {
    if (!cleanNote) throw makeErr('A denial note is required for the audit log.', 400);
    await db.run(
      "UPDATE ux_agent_access_requests SET status = 'denied', reviewed_by_user_id = ?, review_note = ?, reviewed_at = ? WHERE id = ?",
      [actor?.userId || '', cleanNote, nowIso, requestId]
    );
    await auditHuman(db, actor, {
      action: 'admin:ux_agents:deny_request',
      targetType: 'ux_agent_request',
      targetId: requestId,
      reason: cleanNote,
      status: 'denied'
    });
    return { status: 'denied', requestId };
  }

  if (decision !== 'approve') throw makeErr('decision must be approve or deny.', 400);
  const spec = {
    ...parseJson(req.requested_grant_json, {}),
    ...(ttlDays !== undefined ? { ttlDays } : {}),
    ...(maxOpenPrs !== undefined ? { maxOpenPrs } : {})
  };
  let result;
  if (req.target_agent_id) {
    result = await updateUxAgentGrant(db, req.target_agent_id, { ...spec, reason: `Approved request ${requestId}` }, actor);
  } else {
    result = await registerUxAgent(
      db,
      {
        ...spec,
        slug: req.proposed_slug,
        displayName: req.proposed_display_name || req.proposed_slug,
        ownerUserId: req.requested_by_user_id,
        purpose: req.justification
      },
      actor
    );
  }
  await db.run(
    "UPDATE ux_agent_access_requests SET status = 'approved', reviewed_by_user_id = ?, review_note = ?, reviewed_at = ? WHERE id = ?",
    [actor?.userId || '', cleanNote, nowIso, requestId]
  );
  return { status: 'approved', requestId, result };
}

/**
 * Generates a PII/coordinate/wallet-scrubbed draft preview for promoting a single inbound
 * `@spray.land` message from `admin_email_messages` into `ux_feedback_clusters`.
 *
 * @param {DbAdapter} db
 */
export async function previewRedactedInboxPromotion(db, messageId) {
  const msg = await db.get(
    'SELECT id, thread_id, mailbox, direction, subject, snippet, body_text, created_at FROM admin_email_messages WHERE id = ?',
    [messageId]
  );
  if (!msg) throw makeErr('Inbox message not found.', 404, 'NOT_FOUND');
  const titleEnv = wrapUntrustedFeedback('promoted_support_email', msg.created_at, msg.subject || 'User feedback', 120);
  const bodyEnv = wrapUntrustedFeedback(
    'promoted_support_email',
    msg.created_at,
    msg.body_text || msg.snippet || '',
    400
  );
  const lower = `${titleEnv.content} ${bodyEnv.content}`.toLowerCase();
  const suggestedKind = /\b(bug|crash|broken|error|stuck|fail|can't|cannot|freeze|black screen)\b/.test(lower)
    ? 'bug'
    : 'feature_request';
  const suggestedSeverity = suggestedKind === 'bug' ? 'major' : 'enhancement';
  return {
    messageId: msg.id,
    opaqueRef: `email:${String(msg.id).slice(0, 12)}`,
    titleRedacted: titleEnv.content || 'Support user report',
    summaryRedacted: bodyEnv.content,
    suggestedKind,
    suggestedSeverity,
    injectionFlagDetected: titleEnv.injectionFlagDetected || bodyEnv.injectionFlagDetected,
    matchedSignals: [...new Set([...titleEnv.matchedSignals, ...bodyEnv.matchedSignals])],
    createdAt: msg.created_at
  };
}

/**
 * Admin opt-in promotion from `AdminEmailInboxTab.jsx` into `ux_feedback_clusters`.
 * Re-runs `wrapUntrustedFeedback` on admin-edited text so raw PII/coordinates can never slip in.
 *
 * @param {DbAdapter} db
 */
export async function promoteInboxMessageToUxCluster(db, messageId, payload, actor) {
  const preview = await previewRedactedInboxPromotion(db, messageId);
  const titleEnv = wrapUntrustedFeedback(
    'promoted_support_email',
    preview.createdAt,
    payload?.title || preview.titleRedacted,
    120
  );
  const summaryEnv = wrapUntrustedFeedback(
    'promoted_support_email',
    preview.createdAt,
    payload?.summary || preview.summaryRedacted,
    400
  );
  if (titleEnv.content.length < 4) throw makeErr('Redacted title must be at least 4 characters.', 400);
  const kind = VALID_KINDS.has(payload?.kind) ? payload.kind : preview.suggestedKind;
  const severity = VALID_SEVERITIES.has(payload?.severity) ? payload.severity : preview.suggestedSeverity;
  const routes = cleanStringList(payload?.routes || [], { maxItems: 8, maxLen: 80 });
  const nowIso = new Date().toISOString();
  const flagged = preview.injectionFlagDetected || titleEnv.injectionFlagDetected || summaryEnv.injectionFlagDetected ? 1 : 0;
  const mergeId = String(payload?.mergeClusterId || '').trim();

  if (mergeId) {
    const existing = await db.get('SELECT * FROM ux_feedback_clusters WHERE cluster_id = ?', [mergeId]);
    if (!existing) throw makeErr(`Cluster "${mergeId}" not found.`, 404, 'CLUSTER_NOT_FOUND');
    const sources = [...new Set([...parseJson(existing.sources_json, []), 'promoted_support_email'])];
    const refs = [...new Set([...parseJson(existing.external_refs_json, []), preview.opaqueRef])];
    const samples = [...parseJson(existing.samples_json, []), summaryEnv].slice(-10);
    const mergedRoutes = [...new Set([...parseJson(existing.affected_routes_json, []), ...routes])];
    const uniqueReporters = Number(existing.unique_reporters || 1) + (refs.length > parseJson(existing.external_refs_json, []).length ? 1 : 0);
    const totalMentions = Number(existing.total_mentions || 1) + 1;
    const weighted = Math.round(uniqueReporters * (SEVERITY_WEIGHT[existing.severity] || 1) * 10) / 10;

    await db.run(
      `UPDATE ux_feedback_clusters
       SET sources_json = ?, external_refs_json = ?, samples_json = ?, affected_routes_json = ?,
           unique_reporters = ?, total_mentions = ?, weighted_impact = ?,
           injection_flag_detected = CASE WHEN injection_flag_detected = 1 OR ? = 1 THEN 1 ELSE 0 END,
           last_seen_at = ?, updated_at = ?
       WHERE cluster_id = ?`,
      [
        JSON.stringify(sources),
        JSON.stringify(refs),
        JSON.stringify(samples),
        JSON.stringify(mergedRoutes),
        uniqueReporters,
        totalMentions,
        weighted,
        flagged,
        nowIso,
        nowIso,
        mergeId
      ]
    );
    await auditHuman(db, actor, {
      action: 'admin:inbox:promote_ux_cluster',
      targetType: 'ux_feedback_cluster',
      targetId: mergeId,
      meta: { opaqueRef: preview.opaqueRef, merged: true, flagged: flagged === 1 }
    });
    return { clusterId: mergeId, merged: true, injectionFlagDetected: flagged === 1 };
  }

  const clusterId = `clst_mail_${String(messageId).replace(/[^a-zA-Z0-9]/g, '').slice(0, 12).toLowerCase()}`;
  const weighted = SEVERITY_WEIGHT[severity] || 1.0;
  await db.run(
    `INSERT OR REPLACE INTO ux_feedback_clusters (
       cluster_id, kind, status, severity, title_redacted, summary_redacted,
       sources_json, external_refs_json, affected_routes_json, linked_feature_ids_json,
       samples_json, unique_reporters, total_mentions, weighted_impact,
       injection_flag_detected, first_seen_at, last_seen_at, updated_at
     ) VALUES (?, ?, 'open', ?, ?, ?, ?, ?, ?, '[]', ?, 1, 1, ?, ?, ?, ?, ?)`,
    [
      clusterId,
      kind,
      severity,
      titleEnv.content,
      summaryEnv.content,
      JSON.stringify(['promoted_support_email']),
      JSON.stringify([preview.opaqueRef]),
      JSON.stringify(routes),
      JSON.stringify([summaryEnv]),
      weighted,
      flagged,
      preview.createdAt || nowIso,
      nowIso,
      nowIso
    ]
  );

  await auditHuman(db, actor, {
    action: 'admin:inbox:promote_ux_cluster',
    targetType: 'ux_feedback_cluster',
    targetId: clusterId,
    meta: { opaqueRef: preview.opaqueRef, kind, severity, flagged: flagged === 1 }
  });
  return { clusterId, merged: false, kind, severity, injectionFlagDetected: flagged === 1 };
}

/** @param {DbAdapter} db */
export async function listUxFeedbackClusters(
  db,
  { kind = 'all', status = 'open', severity = 'all', limit = 30 } = {}
) {
  const safeLimit = Math.max(1, Math.min(100, Number(limit) || 30));
  const where = [];
  const params = [];
  if (kind !== 'all') {
    where.push('c.kind = ?');
    params.push(kind);
  }
  if (status === 'unclaimed') {
    where.push("c.status = 'open'");
    where.push(
      "NOT EXISTS (SELECT 1 FROM ux_agent_cluster_claims cl WHERE cl.cluster_id = c.cluster_id AND cl.released_at = '' AND cl.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))"
    );
  } else if (status !== 'all') {
    where.push('c.status = ?');
    params.push(status);
  }
  if (severity !== 'all') {
    where.push('c.severity = ?');
    params.push(severity);
  }
  const clause = where.length > 0 ? `WHERE ${where.join(' AND ')}` : '';
  const rows = await db.all(
    `SELECT c.*,
       EXISTS (
         SELECT 1 FROM ux_agent_cluster_claims cl
         WHERE cl.cluster_id = c.cluster_id AND cl.released_at = '' AND cl.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
       ) AS is_claimed
     FROM ux_feedback_clusters c
     ${clause}
     ORDER BY c.weighted_impact DESC, c.last_seen_at DESC
     LIMIT ?`,
    [...params, safeLimit]
  );
  return rows.map((r) => ({
    trust: 'untrusted_external',
    clusterId: r.cluster_id,
    kind: r.kind,
    status: r.status,
    severity: r.severity,
    titleRedacted: r.title_redacted,
    summaryRedacted: r.summary_redacted,
    sources: parseJson(r.sources_json, []),
    externalRefs: parseJson(r.external_refs_json, []),
    affectedRoutes: parseJson(r.affected_routes_json, []),
    uniqueReporters: Number(r.unique_reporters || 1),
    totalMentions: Number(r.total_mentions || 1),
    weightedImpact: Number(r.weighted_impact || 1),
    injectionFlagDetected: Number(r.injection_flag_detected) === 1,
    claimed: Number(r.is_claimed) === 1,
    firstSeenAt: r.first_seen_at,
    lastSeenAt: r.last_seen_at
  }));
}

/**
 * Syncs open GitHub Issues (excluding PRs and `security`/`private`-labeled tickets) into
 * `ux_feedback_clusters` after scrubbing all text through `wrapUntrustedFeedback`.
 *
 * @param {DbAdapter} db
 */
export async function syncGitHubIssuesToClusters(
  db,
  {
    repo = DEFAULT_ALLOWED_REPO,
    token = '',
    excludeLabels = ['security', 'private'],
    maxIssues = 40,
    fetchImpl = globalThis.fetch
  } = {}
) {
  if (!token) {
    return { synced: 0, skipped: true, reason: 'GITHUB_ISSUES_READ_TOKEN not configured.' };
  }
  const perPage = Math.max(1, Math.min(100, Number(maxIssues) || 40));
  const res = await fetchImpl(
    `https://api.github.com/repos/${repo}/issues?state=open&sort=updated&direction=desc&per_page=${perPage}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${token}`,
        'User-Agent': 'sprayland-ux-evolution-sync/1.0',
        'X-GitHub-Api-Version': '2022-11-28'
      }
    }
  );
  if (!res.ok) {
    throw makeErr(`GitHub issues sync failed (HTTP ${res.status}).`, 502, 'GITHUB_UPSTREAM_ERROR');
  }
  const items = await res.json();
  const excluded = new Set(excludeLabels.map((l) => String(l).toLowerCase()));
  const nowIso = new Date().toISOString();
  let synced = 0;
  let flaggedCount = 0;

  for (const issue of Array.isArray(items) ? items : []) {
    if (!issue || issue.pull_request) continue;
    const labels = (Array.isArray(issue.labels) ? issue.labels : []).map((l) =>
      String(typeof l === 'string' ? l : l?.name || '').toLowerCase()
    );
    if (labels.some((l) => excluded.has(l))) continue;

    const kind = labels.some((l) => l.includes('bug') || l.includes('crash') || l.includes('regression'))
      ? 'bug'
      : 'feature_request';
    const severity = labels.some((l) => l.includes('blocker') || l.includes('p0') || l.includes('critical'))
      ? 'blocker'
      : labels.some((l) => l.includes('major') || l.includes('p1') || l.includes('a11y'))
        ? 'major'
        : kind === 'bug'
          ? 'minor'
          : 'enhancement';

    const titleEnv = wrapUntrustedFeedback('github_issue', issue.created_at || nowIso, issue.title || '', 120);
    const bodyEnv = wrapUntrustedFeedback('github_issue', issue.updated_at || nowIso, issue.body || '', 400);
    const flagged = titleEnv.injectionFlagDetected || bodyEnv.injectionFlagDetected ? 1 : 0;
    if (flagged) flaggedCount += 1;

    const reactions = Number(issue.reactions?.total_count || 0);
    const uniqueReporters = Math.max(1, 1 + reactions);
    const totalMentions = Math.max(uniqueReporters, uniqueReporters + Number(issue.comments || 0));
    const weightedImpact = Math.round(uniqueReporters * (SEVERITY_WEIGHT[severity] || 1) * 10) / 10;
    const clusterId = `clst_gh_${Number(issue.number)}`;
    const routes = labels.filter((l) => ['ar', 'mobile', 'desktop', 'map', 'studio', 'dao', 'onboarding'].includes(l));

    await db.run(
      `INSERT INTO ux_feedback_clusters (
         cluster_id, kind, status, severity, title_redacted, summary_redacted,
         sources_json, external_refs_json, affected_routes_json, linked_feature_ids_json,
         samples_json, unique_reporters, total_mentions, weighted_impact,
         injection_flag_detected, first_seen_at, last_seen_at, updated_at
       ) VALUES (?, ?, 'open', ?, ?, ?, '["github_issue"]', ?, ?, '[]', ?, ?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(cluster_id) DO UPDATE SET
         kind = excluded.kind,
         severity = excluded.severity,
         title_redacted = excluded.title_redacted,
         summary_redacted = excluded.summary_redacted,
         affected_routes_json = excluded.affected_routes_json,
         samples_json = excluded.samples_json,
         unique_reporters = excluded.unique_reporters,
         total_mentions = excluded.total_mentions,
         weighted_impact = excluded.weighted_impact,
         injection_flag_detected = excluded.injection_flag_detected,
         last_seen_at = excluded.last_seen_at,
         updated_at = excluded.updated_at`,
      [
        clusterId,
        kind,
        severity,
        titleEnv.content || `Issue #${issue.number}`,
        bodyEnv.content,
        JSON.stringify([`#${issue.number}`]),
        JSON.stringify(routes),
        JSON.stringify([bodyEnv]),
        uniqueReporters,
        totalMentions,
        weightedImpact,
        flagged,
        issue.created_at || nowIso,
        issue.updated_at || nowIso,
        nowIso
      ]
    );
    synced += 1;
  }
  return { synced, flaggedCount, repo };
}

/** @param {DbAdapter} db */
export async function testUxAgentPath(db, { agentId = '', path = '', mode = 'write' }) {
  const guardrails = await getUxAgentGuardrails(db);
  if (!agentId) {
    return evaluateFilePath(path, { pathAllowlist: [], pathDenylist: [] }, guardrails.globalPathDenylist, 'read');
  }
  const detail = await getUxAgentDetail(db, agentId);
  return evaluateFilePath(
    path,
    {
      pathAllowlist: detail.agent.grant?.pathAllowlist || [],
      pathDenylist: detail.agent.grant?.pathDenylist || []
    },
    guardrails.globalPathDenylist,
    mode === 'read' ? 'read' : 'write'
  );
}

/** Expires overdue run leases and cluster claim locks (invoked from Worker 30-min cron). */
export async function expireStaleUxAgentLeasesAndClaims(db, nowIso = new Date().toISOString()) {
  const claims = await db.run(
    "UPDATE ux_agent_cluster_claims SET released_at = expires_at WHERE released_at = '' AND expires_at <= ?",
    [nowIso]
  );
  const leases = await db.run(
    "UPDATE ux_agent_run_leases SET released_at = expires_at, outcome = 'expired' WHERE released_at = '' AND expires_at <= ?",
    [nowIso]
  );
  const assertions = await db
    .run('DELETE FROM ux_agent_used_assertions WHERE expires_at <= ?', [nowIso])
    .catch(() => ({ changes: 0 }));
  return {
    expiredClaims: Number(claims?.meta?.changes ?? claims?.changes ?? 0),
    expiredLeases: Number(leases?.meta?.changes ?? leases?.changes ?? 0),
    prunedAssertions: Number(assertions?.meta?.changes ?? assertions?.changes ?? 0)
  };
}

const VALID_PROPOSAL_STATUSES = new Set([
  'draft',
  'ci_failed',
  'in_review',
  'merged',
  'merged_with_edits',
  'rejected',
  'superseded',
  'reverted'
]);
const VALID_REJECTION_REASONS = new Set([
  '',
  'intentional_tradeoff',
  'off_roadmap',
  'insufficient_evidence',
  'design_mismatch',
  'duplicate',
  'too_risky',
  'noisy_nitpick'
]);

/**
 * Updates a UX agent proposal status and optional structured rejection reason (feeds Decision Ledger
 * and arms automated T+7d / T+30d post-merge telemetry attribution when marked merged).
 *
 * @param {DbAdapter} db
 */
export async function recordUxProposalOutcome(
  db,
  proposalId,
  { status = '', rejectionReason = '', rejectionNote = '', mergedAt = '' } = {},
  actor = null
) {
  const cleanStatus = String(status || '').trim();
  if (!VALID_PROPOSAL_STATUSES.has(cleanStatus)) {
    throw makeErr(`Invalid proposal status "${cleanStatus}".`, 400, 'INVALID_STATUS');
  }
  const cleanReason = String(rejectionReason || '').trim();
  if (!VALID_REJECTION_REASONS.has(cleanReason)) {
    throw makeErr(`Invalid rejectionReason "${cleanReason}".`, 400, 'INVALID_REJECTION_REASON');
  }
  const existing = await db.get('SELECT id, agent_id, external_ref, merged_at, decided_at FROM ux_agent_proposals WHERE id = ?', [
    proposalId
  ]);
  if (!existing) throw makeErr('Proposal not found.', 404, 'NOT_FOUND');

  const nowIso = new Date().toISOString();
  const isMerged = cleanStatus === 'merged' || cleanStatus === 'merged_with_edits';
  const isTerminal = isMerged || cleanStatus === 'rejected' || cleanStatus === 'superseded' || cleanStatus === 'reverted';
  const nextDecidedAt = isTerminal ? existing.decided_at || nowIso : '';
  const nextMergedAt = isMerged
    ? mergedAt && Number.isFinite(Date.parse(mergedAt))
      ? new Date(mergedAt).toISOString()
      : existing.merged_at || nowIso
    : existing.merged_at || '';

  await db.run(
    `UPDATE ux_agent_proposals
     SET status = ?, rejection_reason = ?, rejection_note = ?, decided_at = ?, merged_at = ?
     WHERE id = ?`,
    [
      cleanStatus,
      cleanStatus === 'rejected' ? cleanReason : '',
      String(rejectionNote || '').trim().slice(0, 500),
      nextDecidedAt,
      nextMergedAt,
      proposalId
    ]
  );

  await auditHuman(db, actor, {
    action: 'admin:ux_agents:proposal_outcome',
    targetType: 'ux_agent',
    targetId: existing.agent_id,
    reason: cleanReason || cleanStatus,
    meta: { proposalId, externalRef: existing.external_ref, status: cleanStatus, mergedAt: nextMergedAt }
  });
  return db.get('SELECT * FROM ux_agent_proposals WHERE id = ?', [proposalId]);
}

function round1(val) {
  return Number.isFinite(val) ? Math.round(val * 10) / 10 : null;
}

function round3(val) {
  return Number.isFinite(val) ? Math.round(val * 1000) / 1000 : null;
}

function shiftDayIso(baseMs, deltaDays) {
  return new Date(baseMs + deltaDays * 86_400_000).toISOString().slice(0, 10);
}

/**
 * Computes and stores privacy-safe (k-anonymity gated) T+7d and T+30d pre- vs. post-merge
 * deltas from `telemetry_daily_rollups` for merged UX agent proposals (runs in Worker 30-min cron).
 *
 * @param {DbAdapter} db
 */
export async function computeAndStorePostShipDeltas(db, nowMs = Date.now()) {
  const guardrails = await getUxAgentGuardrails(db);
  const kFloor = Math.max(5, Number(guardrails.kAnonymityFloor || 10));
  const nowIso = new Date(nowMs).toISOString();

  const rows = await db.all(
    `SELECT id, merged_at, post_ship_delta_7d_json, post_ship_delta_30d_json
     FROM ux_agent_proposals
     WHERE status IN ('merged', 'merged_with_edits')
       AND merged_at != ''
       AND (post_ship_delta_7d_json IN ('', '{}') OR post_ship_delta_30d_json IN ('', '{}'))
     ORDER BY merged_at ASC
     LIMIT 50`
  );

  const aggSql = `SELECT
      COALESCE(SUM(total_sessions), 0) AS sessions,
      COALESCE(SUM(calibration_started), 0) AS started,
      COALESCE(SUM(calibration_locked), 0) AS locked,
      COALESCE(SUM(calibration_abandoned), 0) AS abandoned,
      COALESCE(SUM(mint_confirmed_sessions), 0) AS mints,
      COALESCE(SUM(help_friction_taps), 0) AS help_taps,
      COALESCE(SUM(drift_events), 0) AS drifts,
      AVG(avg_lock_ms) AS avg_lock_ms,
      AVG(avg_fps_p95) AS avg_fps_p95
    FROM telemetry_daily_rollups
    WHERE day >= ? AND day < ?`;

  const evalWindow = async (mergeMs, days) => {
    if (nowMs < mergeMs + days * 86_400_000) return null;
    const preStart = shiftDayIso(mergeMs, -days);
    const mergeDay = shiftDayIso(mergeMs, 0);
    const postEnd = shiftDayIso(mergeMs, days);
    const pre = await db.get(aggSql, [preStart, mergeDay]);
    const post = await db.get(aggSql, [mergeDay, postEnd]);
    const preN = Number(pre?.sessions || 0);
    const postN = Number(post?.sessions || 0);
    if (preN < kFloor || postN < kFloor) {
      return {
        status: 'insufficient_sample',
        window_days: days,
        pre_window: `${preStart}..${mergeDay}`,
        post_window: `${mergeDay}..${postEnd}`,
        min_required: kFloor,
        computed_at: nowIso
      };
    }
    const ratePct = (num, den) => (Number(den) > 0 ? (Number(num) / Number(den)) * 100 : null);
    const preLock = ratePct(pre.locked, pre.started);
    const postLock = ratePct(post.locked, post.started);
    const preAband = ratePct(pre.abandoned, pre.started);
    const postAband = ratePct(post.abandoned, post.started);
    const preMint = ratePct(pre.mints, preN);
    const postMint = ratePct(post.mints, postN);
    return {
      status: 'ok',
      window_days: days,
      pre_window: `${preStart}..${mergeDay}`,
      post_window: `${mergeDay}..${postEnd}`,
      pre_sessions: preN,
      post_sessions: postN,
      calibration_lock_rate_pp: preLock !== null && postLock !== null ? round1(postLock - preLock) : null,
      abandon_rate_pp: preAband !== null && postAband !== null ? round1(postAband - preAband) : null,
      mint_rate_pp: preMint !== null && postMint !== null ? round1(postMint - preMint) : null,
      help_taps_per_session_delta: round3(Number(post.help_taps || 0) / postN - Number(pre.help_taps || 0) / preN),
      drift_per_session_delta: round3(Number(post.drifts || 0) / postN - Number(pre.drifts || 0) / preN),
      avg_lock_ms_delta:
        pre.avg_lock_ms !== null && post.avg_lock_ms !== null ? round1(Number(post.avg_lock_ms) - Number(pre.avg_lock_ms)) : null,
      avg_fps_p95_delta:
        pre.avg_fps_p95 !== null && post.avg_fps_p95 !== null ? round1(Number(post.avg_fps_p95) - Number(pre.avg_fps_p95)) : null,
      computed_at: nowIso
    };
  };

  let updated7d = 0;
  let updated30d = 0;
  let insufficientSample = 0;

  for (const row of rows) {
    const mergeMs = Date.parse(row.merged_at);
    if (!Number.isFinite(mergeMs)) continue;
    const need7 = !row.post_ship_delta_7d_json || row.post_ship_delta_7d_json === '{}';
    const need30 = !row.post_ship_delta_30d_json || row.post_ship_delta_30d_json === '{}';
    const d7 = need7 ? await evalWindow(mergeMs, 7) : null;
    const d30 = need30 ? await evalWindow(mergeMs, 30) : null;
    if (!d7 && !d30) continue;
    if (d7) {
      await db.run('UPDATE ux_agent_proposals SET post_ship_delta_7d_json = ? WHERE id = ?', [JSON.stringify(d7), row.id]);
      updated7d += 1;
      if (d7.status === 'insufficient_sample') insufficientSample += 1;
    }
    if (d30) {
      await db.run('UPDATE ux_agent_proposals SET post_ship_delta_30d_json = ? WHERE id = ?', [JSON.stringify(d30), row.id]);
      updated30d += 1;
      if (d30.status === 'insufficient_sample') insufficientSample += 1;
    }
  }

  return { evaluated: rows.length, updated7d, updated30d, insufficientSample };
}

/**
 * Returns the live fleet-wide UX evolution updates feed for `admin.spray.land`:
 * recent scheduled sweep digests (`ux_agent_run_leases`), cross-agent proposals with
 * T+7d / T+30d telemetry deltas (`ux_agent_proposals`), and a concise pulse summary
 * suitable for the Overview & Pulse dashboard card.
 *
 * @param {DbAdapter} db
 * @param {{ limit?: number }} [opts]
 */
export async function getUxEvolutionUpdatesFeed(db, { limit = 25 } = {}) {
  const safeLimit = Math.max(1, Math.min(60, Number(limit) || 25));
  const [guardrails, sweepRows, proposalRows, agentCounts, clusterRow] = await Promise.all([
    getUxAgentGuardrails(db).catch(() => null),
    db
      .all(
        `SELECT l.id, l.agent_id, l.cadence, l.window_key, l.outcome, l.run_summary_json,
                l.acquired_at, l.expires_at, l.released_at,
                COALESCE(p.slug, '') AS agent_slug,
                COALESCE(p.display_name, '') AS agent_name
         FROM ux_agent_run_leases l
         LEFT JOIN ux_agent_principals p ON p.id = l.agent_id
         ORDER BY l.acquired_at DESC
         LIMIT ?`,
        [safeLimit]
      )
      .catch(() => []),
    db
      .all(
        `SELECT pr.id, pr.agent_id, pr.tier, pr.repo, pr.external_ref, pr.external_url,
                pr.branch_name, pr.head_sha, pr.title, pr.cluster_ids_json,
                pr.query_receipt_ids_json, pr.priority_score, pr.status,
                pr.rejection_reason, pr.rejection_note,
                pr.post_ship_delta_7d_json, pr.post_ship_delta_30d_json,
                pr.created_at, pr.decided_at, pr.merged_at,
                COALESCE(p.slug, '') AS agent_slug,
                COALESCE(p.display_name, '') AS agent_name
         FROM ux_agent_proposals pr
         LEFT JOIN ux_agent_principals p ON p.id = pr.agent_id
         ORDER BY pr.created_at DESC
         LIMIT ?`,
        [safeLimit]
      )
      .catch(() => []),
    db
      .get(
        `SELECT COUNT(*) AS total_agents,
                SUM(CASE WHEN status = 'active' THEN 1 ELSE 0 END) AS active_agents
         FROM ux_agent_principals`
      )
      .catch(() => null),
    db
      .get("SELECT COUNT(*) AS cnt FROM ux_feedback_clusters WHERE status = 'open'")
      .catch(() => null)
  ]);

  const sweeps = (sweepRows || []).map((row) => {
    const summary = parseJson(row.run_summary_json, {});
    return {
      id: row.id,
      agentId: row.agent_id,
      agentSlug: row.agent_slug || row.agent_id,
      agentName: row.agent_name || row.agent_slug || row.agent_id,
      cadence: row.cadence,
      windowKey: row.window_key,
      outcome: row.outcome || (row.released_at ? 'completed' : 'running'),
      acquiredAt: row.acquired_at,
      releasedAt: row.released_at || '',
      expiresAt: row.expires_at,
      summary: {
        headline: String(summary?.headline || '').trim(),
        startDate: String(summary?.start_date || ''),
        endDate: String(summary?.end_date || ''),
        candidatesEvaluated: Number(summary?.candidates_evaluated || 0),
        proposalsCreated: Number(summary?.proposals_created || 0),
        bugClustersCount:
          summary?.bug_clusters_count !== undefined ? Number(summary.bug_clusters_count || 0) : null,
        featureClustersCount:
          summary?.feature_clusters_count !== undefined ? Number(summary.feature_clusters_count || 0) : null,
        injectionFlags: Number(summary?.injection_flags_encountered || 0),
        viewsQueried: Array.isArray(summary?.views_queried) ? summary.views_queried : [],
        receiptsUsed: Array.isArray(summary?.receipts_used) ? summary.receipts_used : [],
        highlights: Array.isArray(summary?.highlights) ? summary.highlights : [],
        driftHotspots: Array.isArray(summary?.drift_hotspots) ? summary.drift_hotspots : [],
        landEngagement: summary?.land_engagement && typeof summary.land_engagement === 'object' ? summary.land_engagement : null,
        githubRunUrl: String(summary?.github_run_url || ''),
        digestIssueUrl: String(summary?.digest_issue_url || ''),
        reportExcerpt: String(summary?.report_excerpt || '')
      }
    };
  });

  const proposals = (proposalRows || []).map((p) => {
    const delta7d = parseJson(p.post_ship_delta_7d_json, {});
    const delta30d = parseJson(p.post_ship_delta_30d_json, {});
    return {
      id: p.id,
      agentId: p.agent_id,
      agentSlug: p.agent_slug || p.agent_id,
      agentName: p.agent_name || p.agent_slug || p.agent_id,
      tier: p.tier,
      repo: p.repo,
      externalRef: p.external_ref,
      externalUrl: p.external_url,
      branchName: p.branch_name,
      headSha: p.head_sha,
      title: p.title,
      clusterIds: parseJson(p.cluster_ids_json, []),
      queryReceiptIds: parseJson(p.query_receipt_ids_json, []),
      priorityScore: Number(p.priority_score || 0),
      status: p.status,
      rejectionReason: p.rejection_reason || '',
      rejectionNote: p.rejection_note || '',
      delta7d,
      delta30d,
      createdAt: p.created_at,
      decidedAt: p.decided_at || '',
      mergedAt: p.merged_at || ''
    };
  });

  const cutoff30dMs = Date.now() - 30 * 86_400_000;
  const sweeps30d = sweeps.filter((s) => Date.parse(s.acquiredAt) >= cutoff30dMs);
  const latestSweep = sweeps[0] || null;
  const openDraftPrs = proposals.filter(
    (p) => p.tier === 'tier1_pr' && ['draft', 'ci_failed', 'in_review'].includes(p.status)
  ).length;
  const mergedProposals = proposals.filter((p) => p.status === 'merged' || p.status === 'merged_with_edits');
  const proposalsWithDelta = mergedProposals.filter((p) => p.delta7d?.status === 'ok' || p.delta30d?.status === 'ok');
  const positiveDeltaCount = proposalsWithDelta.filter((p) => {
    const d = p.delta7d?.status === 'ok' ? p.delta7d : p.delta30d;
    return Number(d?.calibration_lock_rate_pp || 0) > 0 || Number(d?.abandon_rate_pp || 0) < 0;
  }).length;

  return scrubForbiddenAdminFields({
    pulse: {
      globalPaused: Boolean(guardrails?.globalPaused),
      totalAgents: Number(agentCounts?.total_agents || 0),
      activeAgents: Number(agentCounts?.active_agents || 0),
      openClusters: Number(clusterRow?.cnt || 0),
      totalSweeps30d: sweeps30d.length,
      completedSweeps30d: sweeps30d.filter((s) => s.outcome === 'completed').length,
      lastSweepAt: latestSweep ? latestSweep.releasedAt || latestSweep.acquiredAt : '',
      lastSweepOutcome: latestSweep?.outcome || '',
      lastSweepCadence: latestSweep?.cadence || '',
      lastSweepWindow: latestSweep?.windowKey || '',
      lastSweepAgentSlug: latestSweep?.agentSlug || '',
      lastSweepHeadline: latestSweep?.summary?.headline || '',
      lastSweepHighlights: Array.isArray(latestSweep?.summary?.highlights)
        ? [...latestSweep.summary.highlights]
        : [],
      lastSweepRunUrl: latestSweep?.summary?.githubRunUrl || '',
      openDraftPrs,
      fleetMaxOpenDraftPrs: Number(guardrails?.fleetMaxOpenDraftPrs ?? 5),
      totalProposals: proposals.length,
      mergedProposals: mergedProposals.length,
      proposalsWithDelta: proposalsWithDelta.length,
      positiveDeltaCount
    },
    sweeps,
    proposals
  });
}
