// @ts-check
/**
 * Core Phase 1 God-Mode Admin Portal service layer (`shared/adminService.mjs`).
 * Provides Overview KPIs, Users 360°, Lands & Queue Rescue, AI Agents & Pairings,
 * Unified User Action Stream, RBAC role assignment/revocation, and D1 Schema Inventory.
 *
 * Every read explicitly excludes secret columns (`encrypted_wallet_json`, WebAuthn challenges,
 * private keys) and passes dynamic metadata through `scrubForbiddenAdminFields`.
 */
import {
  ADMIN_ROLE_DEFINITIONS,
  ADMIN_SCHEMA_VERSION,
  isForbiddenAdminColumn,
  listAdminAuditLog,
  redactEmail,
  redactWallet,
  resolveUserAdminRoles,
  scrubForbiddenAdminFields,
  VALID_ADMIN_ROLE_SLUGS,
  verifyAdminAuditChain
} from './adminSecurity.mjs';
import {
  addLandContributor,
  listLandContributorsAndEligible,
  removeLandContributor
} from './mcp/landMutations.mjs';

/** @typedef {import('./types.d.ts').DbAdapter} DbAdapter */

/** @param {DbAdapter} db @param {string} sql @param {any[]} [params] */
async function safeCount(db, sql, params = []) {
  try {
    const row = await db.get(sql, params);
    return Number(row?.cnt ?? 0);
  } catch {
    return 0;
  }
}

/** @param {string} tableName */
function classifyTableDomain(tableName) {
  const t = String(tableName || '').toLowerCase();
  if (t.startsWith('admin_')) return 'Admin, RBAC & Audit';
  if (t.startsWith('abuse_') || t.includes('rate_limit') || t.includes('idempotency') || t.includes('media_upload_hashes')) {
    return 'Abuse & Security';
  }
  if (t.startsWith('user_') || t === 'users' || t.startsWith('webauthn_') || t.startsWith('web_push_')) {
    return 'Identity & Users';
  }
  if (t.startsWith('agent_') || t === 'mcp_pairings' || t === 'land_signature_requests') {
    return 'AI Agents & MCP';
  }
  if (t.startsWith('land_dao') || t.startsWith('dao_') || t.startsWith('proposal_') || t.startsWith('consensus_')) {
    return 'Governance & DAOs';
  }
  if (t.includes('marketplace') || t.includes('deed') || t.includes('fee_ledger') || t.includes('payout_')) {
    return 'Commerce & Deeds';
  }
  if (t.includes('chat') || t === 'land_contributors') {
    return 'Social & Chat';
  }
  if (t.startsWith('sculpture') || t === 'camera_snapshots' || t === 'catalog_model_usage') {
    return '3D Artworks & Media';
  }
  if (t.startsWith('land_trigger') || t.startsWith('trigger_') || t === 'entity_links' || t.startsWith('transport_') || t.startsWith('physical_key') || t === 'land_activities' || t.startsWith('land_quest')) {
    return 'Interactive Primitives';
  }
  if (t.startsWith('land_') || t.startsWith('parcel_') || t.startsWith('calibration_')) {
    return 'Lands & Spatial';
  }
  if (t.includes('telemetry') || t.includes('status_probe') || t === 'ops_events' || t === 'relayer_usage') {
    return 'Telemetry & Ops';
  }
  return 'Other';
}

/**
 * Returns real-time God-Mode overview KPIs, security posture, telemetry summary, and audit health.
 * @param {DbAdapter} db
 * @param {{
 *   basinConfigured?: boolean,
 *   cfAccessConfigured?: boolean,
 *   opsMcpConfigured?: boolean,
 *   r2Enabled?: boolean,
 *   chainNetwork?: string,
 *   envAdminCount?: number
 * }} [runtime]
 */
export async function getAdminOverviewStats(db, runtime = {}) {
  const nowIso = new Date().toISOString();
  const since24hIso = new Date(Date.now() - 86_400_000).toISOString();
  const since7dIso = new Date(Date.now() - 7 * 86_400_000).toISOString();
  const since24hMs = Date.now() - 86_400_000;

  const [
    totalUsers,
    humanUsers,
    newUsers24h,
    newUsers7d,
    activeLogins24h,
    totalLands,
    frozenLands,
    totalSculptures,
    hiddenSculptures,
    newSculptures24h,
    agentAccounts,
    connectedPairings,
    pendingSignatures,
    stalePendingSignatures,
    activeAbuseStrikes,
    activeMutes,
    actions24h,
    unexportedBasinActions,
    passkeyUsers,
    rbacAssignments,
    auditEntries,
    tableCount,
    totalViewsRow,
    latestProbe,
    recentAudit,
    topActions24h
  ] = await Promise.all([
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM users'),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM users WHERE id NOT LIKE 'agent:%'"),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?', [since24hIso]),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM users WHERE created_at >= ?', [since7dIso]),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM users WHERE last_login_at >= ?', [since24hIso]),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM land_parcels'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM land_settings WHERE freeze_placements = 1'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM sculptures WHERE hidden = 0'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM sculptures WHERE hidden = 1'),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM sculptures WHERE created_at >= ?', [since24hIso]),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM agent_accounts'),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM mcp_pairings WHERE status = 'connected'"),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM land_signature_requests WHERE status = 'pending'"),
    safeCount(
      db,
      "SELECT COUNT(*) AS cnt FROM land_signature_requests WHERE status = 'pending' AND expires_at != '' AND expires_at < ?",
      [nowIso]
    ),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM abuse_strikes WHERE strikes > 0'),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM abuse_strikes WHERE manual_mute_until != '' AND manual_mute_until > ?", [nowIso]),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM user_action_events WHERE ts_ms >= ?', [since24hMs]),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM user_action_events WHERE basin_exported_at = ''"),
    safeCount(db, 'SELECT COUNT(DISTINCT user_id) AS cnt FROM user_passkeys'),
    safeCount(
      db,
      "SELECT COUNT(*) AS cnt FROM admin_role_assignments WHERE (revoked_at IS NULL OR revoked_at = '') AND (expires_at IS NULL OR expires_at = '' OR expires_at > ?)",
      [nowIso]
    ),
    safeCount(db, 'SELECT COUNT(*) AS cnt FROM admin_audit_log'),
    safeCount(db, "SELECT COUNT(*) AS cnt FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'"),
    db
      .get('SELECT COALESCE(SUM(page_views), 0) AS pv, COALESCE(SUM(in_person_views), 0) AS irl FROM land_view_stats', [])
      .catch(() => ({ pv: 0, irl: 0 })),
    db
      .get('SELECT probed_at, overall_status, avg_latency_ms FROM status_probe_runs ORDER BY probed_at DESC LIMIT 1', [])
      .catch(() => null),
    listAdminAuditLog(db, { limit: 8 }).catch(() => ({ total: 0, entries: [] })),
    db
      .all(
        `SELECT category, action, COUNT(*) AS cnt
         FROM user_action_events
         WHERE ts_ms >= ?
         GROUP BY category, action
         ORDER BY cnt DESC
         LIMIT 8`,
        [since24hMs]
      )
      .catch(() => [])
  ]);

  const auditIntegrity = await verifyAdminAuditChain(db, { limit: 200 }).catch(() => ({
    ok: false,
    checked: 0,
    totalCount: auditEntries
  }));

  return {
    schemaVersion: ADMIN_SCHEMA_VERSION,
    generatedAt: nowIso,
    kpis: {
      totalUsers,
      humanUsers,
      newUsers24h,
      newUsers7d,
      activeLogins24h,
      passkeyUsers,
      totalLands,
      frozenLands,
      totalSculptures,
      hiddenSculptures,
      newSculptures24h,
      totalPageViews: Number(totalViewsRow?.pv || 0),
      totalInPersonViews: Number(totalViewsRow?.irl || 0),
      agentAccounts,
      connectedPairings,
      pendingSignatures,
      stalePendingSignatures,
      activeAbuseStrikes,
      activeMutes,
      actions24h,
      unexportedBasinActions,
      rbacAssignments,
      auditEntries,
      d1TableCount: tableCount
    },
    probe: latestProbe
      ? {
          overallStatus: latestProbe.overall_status || 'operational',
          avgLatencyMs: Number(latestProbe.avg_latency_ms || 0),
          probedAt: latestProbe.probed_at || ''
        }
      : null,
    posture: {
      cfAccessConfigured: Boolean(runtime.cfAccessConfigured),
      opsMcpConfigured: Boolean(runtime.opsMcpConfigured),
      basinConfigured: Boolean(runtime.basinConfigured),
      r2Enabled: Boolean(runtime.r2Enabled),
      chainNetwork: String(runtime.chainNetwork || 'testnet'),
      envAdminAllowlistCount: Number(runtime.envAdminCount || 0),
      hardcodedAdminFallbackRemoved: true,
      auditChainOk: Boolean(auditIntegrity.ok),
      auditChainChecked: Number(auditIntegrity.checked || 0)
    },
    topActions24h: (topActions24h || []).map((r) => ({
      category: r.category || 'app',
      action: r.action || '',
      count: Number(r.cnt || 0)
    })),
    recentAudit: recentAudit.entries || []
  };
}

/**
 * Searches users with safe redaction support (never reads `encrypted_wallet_json`).
 * @param {DbAdapter} db
 * @param {{ query?: string, filter?: string, limit?: number, offset?: number, redactPii?: boolean }} [opts]
 */
export async function searchAdminUsers(
  db,
  { query = '', filter = 'all', limit = 40, offset = 0, redactPii = false } = {}
) {
  const safeLimit = Math.max(1, Math.min(150, Number(limit) || 40));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const q = String(query || '').trim().toLowerCase();
  const nowIso = new Date().toISOString();

  const where = [];
  const params = [];
  if (q) {
    const cleanHandle = q.startsWith('@') ? q.slice(1) : q;
    const like = `%${cleanHandle}%`;
    where.push(
      '(LOWER(u.username) LIKE ? OR LOWER(u.email) LIKE ? OR LOWER(u.wallet_address) LIKE ? OR LOWER(u.id) LIKE ? OR LOWER(u.name) LIKE ?)'
    );
    params.push(like, like, like, like, like);
  }
  if (filter === 'admins') {
    where.push(
      `(u.is_admin = 1 OR EXISTS (SELECT 1 FROM admin_role_assignments ar WHERE ar.user_id = u.id AND ar.revoked_at = '' AND (ar.expires_at = '' OR ar.expires_at > ?)))`
    );
    params.push(nowIso);
  } else if (filter === 'agents') {
    where.push("u.id LIKE 'agent:%'");
  } else if (filter === 'humans') {
    where.push("u.id NOT LIKE 'agent:%'");
  } else if (filter === 'muted') {
    where.push(
      `EXISTS (SELECT 1 FROM abuse_strikes ab WHERE ab.user_id = u.id AND ((ab.manual_mute_until != '' AND ab.manual_mute_until > ?) OR (ab.cooldown_until != '' AND ab.cooldown_until > ?)))`
    );
    params.push(nowIso, nowIso);
  } else if (filter === 'passkeys') {
    where.push('EXISTS (SELECT 1 FROM user_passkeys pk WHERE pk.user_id = u.id)');
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRow = await db.get(`SELECT COUNT(*) AS cnt FROM users u ${whereSql}`, params);

  const rows = await db.all(
    `SELECT
       u.id, u.email, u.name, u.username, u.user_number, u.wallet_address,
       u.profile_public, u.show_agent_names, u.is_admin, u.created_at, u.last_login_at,
       (SELECT COUNT(*) FROM land_parcels lp WHERE lp.first_claimant_sub = u.id) AS lands_count,
       (SELECT COUNT(*) FROM sculptures sc WHERE sc.creator_sub = u.id AND sc.hidden = 0) AS sculptures_count,
       (SELECT COUNT(*) FROM user_passkeys pk WHERE pk.user_id = u.id) AS passkey_count,
       (SELECT COUNT(*) FROM mcp_pairings mp WHERE mp.owner_sub = u.id AND mp.status = 'connected') AS active_agents_count,
       (SELECT COUNT(*) FROM land_signature_requests sr WHERE sr.owner_sub = u.id AND sr.status = 'pending') AS pending_sig_count,
       (SELECT MAX(ab.strikes) FROM abuse_strikes ab WHERE ab.user_id = u.id) AS max_strikes,
       (SELECT MAX(ab.manual_mute_until) FROM abuse_strikes ab WHERE ab.user_id = u.id) AS manual_mute_until
     FROM users u
     ${whereSql}
     ORDER BY u.last_login_at DESC, u.created_at DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  // Batch fetch active RBAC roles for displayed users
  const userIds = (rows || []).map((r) => r.id);
  /** @type {Map<string, string[]>} */
  const rolesByUser = new Map();
  if (userIds.length > 0) {
    try {
      const ph = userIds.map(() => '?').join(',');
      const roleRows = await db.all(
        `SELECT user_id, role_slug FROM admin_role_assignments
         WHERE user_id IN (${ph}) AND revoked_at = '' AND (expires_at = '' OR expires_at > ?)`,
        [...userIds, nowIso]
      );
      for (const rr of roleRows || []) {
        const list = rolesByUser.get(rr.user_id) || [];
        if (!list.includes(rr.role_slug)) list.push(rr.role_slug);
        rolesByUser.set(rr.user_id, list);
      }
    } catch {
      // ignore if RBAC table absent
    }
  }

  return {
    total: Number(countRow?.cnt || 0),
    limit: safeLimit,
    offset: safeOffset,
    redacted: Boolean(redactPii),
    users: (rows || []).map((u) => {
      const assigned = rolesByUser.get(u.id) || [];
      const isMuted = Boolean(u.manual_mute_until && String(u.manual_mute_until) > nowIso);
      return {
        id: u.id,
        userNumber: Number(u.user_number || 0),
        username: u.username || '',
        displayName: u.username ? `@${u.username}` : u.name || 'Creator',
        email: redactPii ? redactEmail(u.email) : u.email || '',
        walletAddress: redactPii ? redactWallet(u.wallet_address) : u.wallet_address || '',
        isAgent: String(u.id || '').startsWith('agent:'),
        isAdmin: Boolean(u.is_admin) || assigned.length > 0,
        roles: assigned,
        profilePublic: Number(u.profile_public ?? 1) !== 0,
        landsCount: Number(u.lands_count || 0),
        sculpturesCount: Number(u.sculptures_count || 0),
        passkeyCount: Number(u.passkey_count || 0),
        activeAgentsCount: Number(u.active_agents_count || 0),
        pendingSigCount: Number(u.pending_sig_count || 0),
        strikes: Number(u.max_strikes || 0),
        isMuted,
        manualMuteUntil: isMuted ? u.manual_mute_until : '',
        createdAt: u.created_at || '',
        lastLoginAt: u.last_login_at || ''
      };
    })
  };
}

/**
 * Full 360° user dossier (strictly scrubbed of `encrypted_wallet_json`, private keys & nonces).
 * @param {DbAdapter} db
 * @param {string} userId
 * @param {{ redactPii?: boolean, cfg?: { adminEmails?: string[] } }} [opts]
 */
export async function getAdminUser360(db, userId, { redactPii = false, cfg = {} } = {}) {
  const id = String(userId || '').trim();
  if (!id) return null;
  const u = await db.get(
    `SELECT id, email, name, username, bio, user_number, wallet_address, custom_payout_address,
            profile_public, show_agent_names, is_admin, created_at, last_login_at
     FROM users WHERE id = ? LIMIT 1`,
    [id]
  );
  if (!u) return null;

  const [
    rbac,
    passkeys,
    lands,
    contributedLands,
    sculptures,
    pairings,
    pendingRequests,
    strikes,
    triedFeatures,
    actions
  ] = await Promise.all([
    resolveUserAdminRoles(db, u, cfg),
    db
      .all(
        `SELECT id, credential_id, rp_id, device_label, sign_count, created_at, last_used_at
           FROM user_passkeys WHERE user_id = ? ORDER BY created_at DESC`,
        [id]
      )
      .catch(() => []),
    db
      .all(
        `SELECT lp.parcel_id, lp.geohash, lp.sculpture_count, lp.updated_at,
                  pc.custom_name, ls.freeze_placements, ls.require_approval, ls.og_image_mode,
                  COALESCE(lvs.page_views, 0) AS page_views, COALESCE(lvs.in_person_views, 0) AS in_person_views
           FROM land_parcels lp
           LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
           LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
           LEFT JOIN land_view_stats lvs ON lvs.parcel_id = lp.parcel_id
           WHERE lp.first_claimant_sub = ?
           ORDER BY lp.updated_at DESC LIMIT 50`,
        [id]
      )
      .catch(() => []),
    db
      .all(
        `SELECT lc.parcel_id, lc.can_edit_sculptures, lc.added_by_sub, lc.created_at,
                pc.custom_name, lp.first_claimant_sub, ou.username AS owner_username
         FROM land_contributors lc
         LEFT JOIN parcel_curations pc ON pc.parcel_id = lc.parcel_id
         LEFT JOIN land_parcels lp ON lp.parcel_id = lc.parcel_id
         LEFT JOIN users ou ON ou.id = lp.first_claimant_sub
         WHERE lc.contributor_sub = ?
         ORDER BY lc.created_at DESC LIMIT 50`,
        [id]
      )
      .catch(() => []),
      db
        .all(
          `SELECT id, title, parcel_id, place_name, country, voxel_count, pol_score, hidden, hidden_reason, token_id, created_at
           FROM sculptures WHERE creator_sub = ? ORDER BY created_at DESC LIMIT 50`,
          [id]
        )
        .catch(() => []),
      db
        .all(
          `SELECT code, status, agent_name, agent_address, key_connected, connected_at, last_active_at, expires_at
           FROM mcp_pairings WHERE owner_sub = ? ORDER BY last_active_at DESC LIMIT 25`,
          [id]
        )
        .catch(() => []),
      db
        .all(
          `SELECT id, action, parcel_id, sculpture_id, requested_by, agent_name, status, created_at, expires_at
           FROM land_signature_requests WHERE owner_sub = ? ORDER BY created_at DESC LIMIT 40`,
          [id]
        )
        .catch(() => []),
      db
        .all(
          `SELECT actor_key, actor_type, strikes, total_violations, last_strike_at, cooldown_until,
                  last_reason, last_scope, manual_mute_until, ticker_suppressed, admin_note, updated_at
           FROM abuse_strikes WHERE user_id = ? OR actor_key = ? ORDER BY strikes DESC`,
          [id, `user:${id}`]
        )
        .catch(() => []),
      db
        .all(
          `SELECT feature_id, first_tried_at, source FROM user_tried_features WHERE user_sub = ? ORDER BY first_tried_at DESC`,
          [id]
        )
        .catch(() => []),
      db
        .all(
          `SELECT id, ts_ms, action, category, parcel_id, sculpture_id, status, latency_ms,
                  actor_type, agent_id, country, cf_colo, geohash_6, meta_json, created_at
           FROM user_action_events WHERE user_id = ? ORDER BY ts_ms DESC LIMIT 80`,
          [id]
        )
        .catch(() => [])
    ]);

  return scrubForbiddenAdminFields({
    redacted: Boolean(redactPii),
    user: {
      id: u.id,
      userNumber: Number(u.user_number || 0),
      username: u.username || '',
      displayName: u.username ? `@${u.username}` : u.name || 'Creator',
      email: redactPii ? redactEmail(u.email) : u.email || '',
      bio: u.bio || '',
      walletAddress: redactPii ? redactWallet(u.wallet_address) : u.wallet_address || '',
      customPayoutAddress: redactPii
        ? redactWallet(u.custom_payout_address)
        : u.custom_payout_address || '',
      profilePublic: Number(u.profile_public ?? 1) !== 0,
      showAgentNames: Number(u.show_agent_names || 0) === 1,
      isAgent: String(u.id || '').startsWith('agent:'),
      isAdmin: rbac.isAdmin,
      createdAt: u.created_at || '',
      lastLoginAt: u.last_login_at || ''
    },
    rbac: {
      roles: rbac.roles,
      primaryRole: rbac.primaryRole,
      permissions: rbac.permissions,
      assignments: rbac.assignments,
      inEnvAllowlist: Boolean(rbac.inEnvAllowlist)
    },
    passkeys: (passkeys || []).map((p) => ({
      id: p.id,
      rpId: p.rp_id || '',
      deviceLabel: p.device_label || 'Passkey',
      signCount: Number(p.sign_count || 0),
      createdAt: p.created_at || '',
      lastUsedAt: p.last_used_at || ''
    })),
    lands: (lands || []).map((l) => ({
      parcelId: l.parcel_id,
      name: l.custom_name || l.parcel_id,
      geohash: l.geohash || '',
      sculptureCount: Number(l.sculpture_count || 0),
      frozen: Number(l.freeze_placements || 0) === 1,
      requireApproval: Number(l.require_approval || 0) === 1,
      ogImageMode: l.og_image_mode || 'auto',
      pageViews: Number(l.page_views || 0),
      inPersonViews: Number(l.in_person_views || 0),
      updatedAt: l.updated_at || ''
    })),
    contributedLands: (contributedLands || []).map((cl) => ({
      parcelId: cl.parcel_id,
      name: cl.custom_name || cl.parcel_id,
      ownerHandle: cl.owner_username ? `@${cl.owner_username}` : cl.first_claimant_sub || 'Land Holder',
      canEditSculptures: Number(cl.can_edit_sculptures ?? 1) !== 0,
      addedBySub: cl.added_by_sub || '',
      addedAt: cl.created_at || ''
    })),
    sculptures: (sculptures || []).map((s) => ({
      id: s.id,
      title: s.title || 'Untitled',
      parcelId: s.parcel_id || '',
      placeName: s.place_name || '',
      country: s.country || '',
      voxelCount: Number(s.voxel_count || 0),
      polScore: Number(s.pol_score || 0),
      hidden: Number(s.hidden || 0) === 1,
      hiddenReason: s.hidden_reason || '',
      tokenId: s.token_id || '',
      createdAt: s.created_at || ''
    })),
    pairings: (pairings || []).map((p) => ({
      code: p.code,
      status: p.status || 'pending',
      agentName: p.agent_name || '',
      agentAddress: redactPii ? redactWallet(p.agent_address) : p.agent_address || '',
      keyConnected: Number(p.key_connected || 0) === 1,
      connectedAt: p.connected_at || '',
      lastActiveAt: p.last_active_at || '',
      expiresAt: p.expires_at || ''
    })),
    signatureRequests: (pendingRequests || []).map((r) => ({
      id: r.id,
      action: r.action || '',
      parcelId: r.parcel_id || '',
      sculptureId: r.sculpture_id || '',
      requestedBy: r.requested_by || '',
      agentName: r.agent_name || '',
      status: r.status || 'pending',
      createdAt: r.created_at || '',
      expiresAt: r.expires_at || ''
    })),
    abuseStrikes: strikes || [],
    triedFeatures: (triedFeatures || []).map((f) => ({
      featureId: f.feature_id,
      firstTriedAt: f.first_tried_at || '',
      source: f.source || ''
    })),
    recentActions: (actions || []).map((a) => ({
      id: a.id,
      tsMs: Number(a.ts_ms || 0),
      action: a.action || '',
      category: a.category || 'app',
      parcelId: a.parcel_id || '',
      sculptureId: a.sculpture_id || '',
      status: a.status || 'ok',
      latencyMs: a.latency_ms === null || a.latency_ms === undefined ? null : Number(a.latency_ms),
      actorType: a.actor_type || 'user',
      agentId: a.agent_id || '',
      country: a.country || '',
      cfColo: a.cf_colo || '',
      geohash6: a.geohash_6 || '',
      meta: parseJsonSafe(a.meta_json),
      createdAt: a.created_at || ''
    }))
  });
}

/**
 * Searches lands across `land_parcels` with moderation/queue counts.
 * @param {DbAdapter} db
 * @param {{ query?: string, filter?: string, limit?: number, offset?: number }} [opts]
 */
export async function searchAdminLands(
  db,
  { query = '', filter = 'all', limit = 40, offset = 0 } = {}
) {
  const safeLimit = Math.max(1, Math.min(150, Number(limit) || 40));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const q = String(query || '').trim().toLowerCase();

  const where = [];
  const params = [];
  if (q) {
    const like = `%${q}%`;
    where.push(
      `(LOWER(lp.parcel_id) LIKE ? OR LOWER(COALESCE(pc.custom_name, '')) LIKE ? OR LOWER(COALESCE(u.username, '')) LIKE ? OR LOWER(lp.geohash) LIKE ? OR EXISTS (SELECT 1 FROM land_contributors lc LEFT JOIN users cu ON cu.id = lc.contributor_sub WHERE lc.parcel_id = lp.parcel_id AND (LOWER(COALESCE(cu.username, '')) LIKE ? OR LOWER(COALESCE(lc.contributor_name, '')) LIKE ?)))`
    );
    params.push(like, like, like, like, like, like);
  }
  if (filter === 'frozen') {
    where.push('COALESCE(ls.freeze_placements, 0) = 1');
  } else if (filter === 'pending_queue') {
    where.push("EXISTS (SELECT 1 FROM land_signature_requests sr WHERE sr.parcel_id = lp.parcel_id AND sr.status = 'pending')");
  } else if (filter === 'has_hidden') {
    where.push('EXISTS (SELECT 1 FROM sculptures sc WHERE sc.parcel_id = lp.parcel_id AND sc.hidden = 1)');
  } else if (filter === 'has_contributors') {
    where.push('EXISTS (SELECT 1 FROM land_contributors lc WHERE lc.parcel_id = lp.parcel_id)');
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRow = await db.get(
    `SELECT COUNT(*) AS cnt
     FROM land_parcels lp
     LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
     LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
     LEFT JOIN users u ON u.id = lp.first_claimant_sub
     ${whereSql}`,
    params
  );

  const rows = await db.all(
    `SELECT
       lp.parcel_id, lp.geohash, lp.center_lat, lp.center_lng, lp.first_claimant_sub,
       lp.sculpture_count, lp.updated_at,
       pc.custom_name, u.username AS owner_username,
       COALESCE(ls.freeze_placements, 0) AS freeze_placements,
       COALESCE(ls.require_approval, 0) AS require_approval,
       COALESCE(ls.og_image_mode, 'auto') AS og_image_mode,
       COALESCE(ls.og_preview_sig, '') AS og_preview_sig,
       COALESCE(lss.status, '') AS steward_status,
       COALESCE(lvs.page_views, 0) AS page_views,
       COALESCE(lvs.in_person_views, 0) AS in_person_views,
       (SELECT COUNT(*) FROM sculptures sc WHERE sc.parcel_id = lp.parcel_id AND sc.hidden = 0) AS live_sculptures,
       (SELECT COUNT(*) FROM sculptures sc WHERE sc.parcel_id = lp.parcel_id AND sc.hidden = 1) AS hidden_sculptures,
       (SELECT COUNT(*) FROM land_signature_requests sr WHERE sr.parcel_id = lp.parcel_id AND sr.status = 'pending') AS pending_requests,
       (SELECT COUNT(*) FROM land_contributors lc WHERE lc.parcel_id = lp.parcel_id) AS contributor_count
     FROM land_parcels lp
     LEFT JOIN parcel_curations pc ON pc.parcel_id = lp.parcel_id
     LEFT JOIN land_settings ls ON ls.parcel_id = lp.parcel_id
     LEFT JOIN land_steward_state lss ON lss.parcel_id = lp.parcel_id
     LEFT JOIN land_view_stats lvs ON lvs.parcel_id = lp.parcel_id
     LEFT JOIN users u ON u.id = lp.first_claimant_sub
     ${whereSql}
     ORDER BY pending_requests DESC, lp.updated_at DESC
     LIMIT ? OFFSET ?`,
    [...params, safeLimit, safeOffset]
  );

  // Batch-load contributors for returned lands in a single query
  const parcelIds = (rows || []).map((r) => String(r.parcel_id || '')).filter(Boolean);
  /** @type {Map<string, any[]>} */
  const contributorsByParcel = new Map();
  if (parcelIds.length > 0) {
    try {
      const ph = parcelIds.map(() => '?').join(', ');
      const contribRows = await db.all(
        `SELECT lc.parcel_id, lc.contributor_sub, lc.contributor_name, lc.added_by_sub, lc.created_at,
                COALESCE(cu.username, '') AS username
         FROM land_contributors lc
         LEFT JOIN users cu ON cu.id = lc.contributor_sub
         WHERE lc.parcel_id IN (${ph})
         ORDER BY lc.created_at DESC`,
        parcelIds
      );
      for (const cr of contribRows || []) {
        const list = contributorsByParcel.get(cr.parcel_id) || [];
        list.push({
          contributorSub: cr.contributor_sub,
          username: cr.username || '',
          displayName: cr.username ? `@${cr.username}` : cr.contributor_name || 'Artist',
          addedBySub: cr.added_by_sub || '',
          createdAt: cr.created_at || ''
        });
        contributorsByParcel.set(cr.parcel_id, list);
      }
    } catch {
      // ignore if table absent
    }
  }

  return {
    total: Number(countRow?.cnt || 0),
    limit: safeLimit,
    offset: safeOffset,
    lands: (rows || []).map((r) => {
      const contribs = contributorsByParcel.get(r.parcel_id) || [];
      return {
        parcelId: r.parcel_id,
        customName: r.custom_name || '',
        displayName: r.custom_name || r.parcel_id,
        geohash: r.geohash || '',
        centerLat: Number(r.center_lat || 0),
        centerLng: Number(r.center_lng || 0),
        ownerSub: r.first_claimant_sub || '',
        ownerHandle: r.owner_username ? `@${r.owner_username}` : r.first_claimant_sub || 'Unknown',
        liveSculptures: Number(r.live_sculptures || 0),
        hiddenSculptures: Number(r.hidden_sculptures || 0),
        pendingRequests: Number(r.pending_requests || 0),
        contributorCount: Math.max(Number(r.contributor_count || 0), contribs.length),
        contributors: contribs,
        frozen: Number(r.freeze_placements || 0) === 1,
        requireApproval: Number(r.require_approval || 0) === 1,
        ogImageMode: r.og_image_mode || 'auto',
        ogPreviewSig: r.og_preview_sig || '',
        stewardStatus: r.steward_status || '',
        pageViews: Number(r.page_views || 0),
        inPersonViews: Number(r.in_person_views || 0),
        updatedAt: r.updated_at || ''
      };
    })
  };
}

/**
 * Lists pending / stuck `land_signature_requests` for queue rescue.
 * @param {DbAdapter} db
 * @param {{ status?: string, parcelId?: string, limit?: number }} [opts]
 */
export async function listAdminSignatureQueue(
  db,
  { status = 'pending', parcelId = '', limit = 80 } = {}
) {
  const safeLimit = Math.max(1, Math.min(200, Number(limit) || 80));
  const where = [];
  const params = [];
  if (status && status !== 'all') {
    where.push('sr.status = ?');
    params.push(status);
  }
  if (parcelId.trim()) {
    where.push('UPPER(sr.parcel_id) = ?');
    params.push(parcelId.trim().toUpperCase());
  }
  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const nowIso = new Date().toISOString();
  const rows = await db.all(
    `SELECT sr.id, sr.pairing_code, sr.owner_sub, sr.action, sr.parcel_id, sr.sculpture_id,
            sr.requested_by, sr.agent_name, sr.status, sr.created_at, sr.updated_at, sr.expires_at,
            u.username AS owner_username, pc.custom_name AS land_name,
            CASE WHEN sr.sculpture_id != '' AND NOT EXISTS (SELECT 1 FROM sculptures sc WHERE sc.id = sr.sculpture_id) THEN 1 ELSE 0 END AS missing_target_sculpture
     FROM land_signature_requests sr
     LEFT JOIN users u ON u.id = sr.owner_sub
     LEFT JOIN parcel_curations pc ON pc.parcel_id = sr.parcel_id
     ${whereSql}
     ORDER BY sr.created_at DESC
     LIMIT ?`,
    [...params, safeLimit]
  );

  return {
    requests: (rows || []).map((r) => ({
      id: r.id,
      pairingCode: r.pairing_code || '',
      ownerSub: r.owner_sub || '',
      ownerHandle: r.owner_username ? `@${r.owner_username}` : r.owner_sub || '',
      action: r.action || '',
      parcelId: r.parcel_id || '',
      landName: r.land_name || r.parcel_id || '',
      sculptureId: r.sculpture_id || '',
      requestedBy: r.requested_by || '',
      agentName: r.agent_name || '',
      status: r.status || 'pending',
      isExpired: Boolean(r.expires_at && r.expires_at < nowIso),
      missingTargetSculpture: Number(r.missing_target_sculpture || 0) === 1,
      createdAt: r.created_at || '',
      updatedAt: r.updated_at || '',
      expiresAt: r.expires_at || ''
    }))
  };
}

/**
 * Freezes or unfreezes placements on a land parcel.
 * @param {DbAdapter} db
 * @param {{ parcelId: string, frozen: boolean }} opts
 */
export async function adminSetLandFreeze(db, { parcelId, frozen }) {
  const pid = String(parcelId || '').trim().toUpperCase();
  if (!pid) {
    const err = /** @type {any} */ (new Error('parcelId is required'));
    err.statusCode = 400;
    throw err;
  }
  const parcel = await db.get(
    'SELECT parcel_id, first_claimant_sub, first_claimant_address FROM land_parcels WHERE UPPER(parcel_id) = ? LIMIT 1',
    [pid]
  );
  if (!parcel) {
    const err = /** @type {any} */ (new Error(`Land ${pid} not found`));
    err.statusCode = 404;
    throw err;
  }
  const existing = await db.get(
    'SELECT freeze_placements FROM land_settings WHERE parcel_id = ? LIMIT 1',
    [parcel.parcel_id]
  );
  const beforeFrozen = Number(existing?.freeze_placements || 0) === 1;
  const nextVal = frozen ? 1 : 0;
  const nowIso = new Date().toISOString();

  if (existing) {
    await db.run(
      'UPDATE land_settings SET freeze_placements = ?, updated_at = ? WHERE parcel_id = ?',
      [nextVal, nowIso, parcel.parcel_id]
    );
  } else {
    await db.run(
      `INSERT INTO land_settings (parcel_id, owner_sub, owner_address, freeze_placements, updated_at)
       VALUES (?, ?, ?, ?, ?)`,
      [parcel.parcel_id, parcel.first_claimant_sub || '', parcel.first_claimant_address || '', nextVal, nowIso]
    );
  }
  return { parcelId: parcel.parcel_id, beforeFrozen, frozen: Boolean(frozen), updatedAt: nowIso };
}

/**
 * Lists all current Contributors (and eligible art/IRL visitors) on any Land parcel for Admin review.
 * @param {DbAdapter} db
 * @param {{ parcelId: string, adminUser?: any }} opts
 */
export async function listAdminLandContributors(db, { parcelId, adminUser = null }) {
  const res = await listLandContributorsAndEligible(db, {
    parcelId,
    user: adminUser,
    allowAdminOverride: true
  });
  return scrubForbiddenAdminFields(res);
}

/**
 * Adds a Contributor to any Land parcel on behalf of an Admin operator and notifies the added user.
 * @param {DbAdapter} db
 * @param {{ parcelId: string, adminUser?: any, body?: any }} opts
 */
export async function adminAddLandContributor(db, { parcelId, adminUser = null, body = {} }) {
  const res = await addLandContributor(db, {
    parcelId,
    user: adminUser,
    body,
    allowAdminOverride: true,
    addedByAdmin: true
  });
  return scrubForbiddenAdminFields(res);
}

/**
 * Removes a Contributor from any Land parcel on behalf of an Admin operator.
 * @param {DbAdapter} db
 * @param {{ parcelId: string, contributorSub: string, adminUser?: any }} opts
 */
export async function adminRemoveLandContributor(
  db,
  { parcelId, contributorSub, adminUser = null }
) {
  const res = await removeLandContributor(db, {
    parcelId,
    contributorSub,
    user: adminUser,
    allowAdminOverride: true
  });
  return scrubForbiddenAdminFields(res);
}

/**
 * Cancels / expires a stuck pending signature request (also marks matching unread approval notifications read).
 * @param {DbAdapter} db
 * @param {{ requestId: string, reason?: string, adminEmail?: string }} opts
 */
export async function adminCancelSignatureRequest(db, { requestId, reason = '', adminEmail = '' }) {
  const id = String(requestId || '').trim();
  if (!id) {
    const err = /** @type {any} */ (new Error('requestId is required'));
    err.statusCode = 400;
    throw err;
  }
  const existing = await db.get(
    'SELECT id, status, action, parcel_id, sculpture_id, owner_sub FROM land_signature_requests WHERE id = ? LIMIT 1',
    [id]
  );
  if (!existing) {
    const err = /** @type {any} */ (new Error('Signature request not found'));
    err.statusCode = 404;
    throw err;
  }
  if (existing.status !== 'pending') {
    return {
      ok: true,
      alreadyResolved: true,
      id: existing.id,
      status: existing.status,
      parcelId: existing.parcel_id || ''
    };
  }
  const nowIso = new Date().toISOString();
  const note = String(reason || 'Cleared via Admin Queue Rescue').trim().slice(0, 240);
  await db.run(
    `UPDATE land_signature_requests
     SET status = 'cancelled', result_json = ?, updated_at = ?
     WHERE id = ? AND status = 'pending'`,
    [JSON.stringify({ cancelledByAdmin: adminEmail || 'admin', reason: note, cancelledAt: nowIso }), nowIso, id]
  );
  // Best-effort clear matching persisted approval notification so bell badges drop cleanly
  await db
    .run(
      `UPDATE user_notifications SET read = 1
       WHERE user_id = ? AND read = 0 AND dedupe_key = ?`,
      [existing.owner_sub || '', `sigreq:${id}`]
    )
    .catch(() => {});

  return {
    ok: true,
    alreadyResolved: false,
    id: existing.id,
    beforeStatus: existing.status,
    status: 'cancelled',
    action: existing.action || '',
    parcelId: existing.parcel_id || '',
    sculptureId: existing.sculpture_id || '',
    reason: note,
    updatedAt: nowIso
  };
}

/**
 * Lists autonomous agent accounts and paired MCP connections (zero nonces/secrets).
 * @param {DbAdapter} db
 * @param {{ query?: string, limit?: number, redactPii?: boolean }} [opts]
 */
export async function searchAdminAgents(db, { query = '', limit = 50, redactPii = false } = {}) {
  const safeLimit = Math.max(1, Math.min(150, Number(limit) || 50));
  const q = String(query || '').trim().toLowerCase();
  const agentWhere = q ? 'WHERE LOWER(name) LIKE ? OR LOWER(framework) LIKE ? OR LOWER(agent_id) LIKE ?' : '';
  const agentParams = q ? [`%${q}%`, `%${q}%`, `%${q}%`, safeLimit] : [safeLimit];

  const [accounts, pairings] = await Promise.all([
    db
      .all(
        `SELECT agent_id, wallet_address, name, framework, description, endpoint_url,
                max_slots, used_slots, activated_lands_count, total_xp, reputation_score,
                status, created_at, last_seen_at
         FROM agent_accounts
         ${agentWhere}
         ORDER BY last_seen_at DESC LIMIT ?`,
        agentParams
      )
      .catch(() => []),
    db
      .all(
        `SELECT mp.code, mp.owner_sub, mp.status, mp.agent_name, mp.agent_address,
                mp.key_connected, mp.connected_at, mp.last_active_at, mp.expires_at,
                u.username AS owner_username
         FROM mcp_pairings mp
         LEFT JOIN users u ON u.id = mp.owner_sub
         ${q ? 'WHERE LOWER(COALESCE(mp.agent_name, \'\')) LIKE ? OR LOWER(COALESCE(u.username, \'\')) LIKE ? OR LOWER(mp.code) LIKE ?' : ''}
         ORDER BY mp.last_active_at DESC LIMIT ?`,
        agentParams
      )
      .catch(() => [])
  ]);

  return {
    accounts: (accounts || []).map((a) => ({
      agentId: a.agent_id,
      walletAddress: redactPii ? redactWallet(a.wallet_address) : a.wallet_address || '',
      name: a.name || 'Autonomous Steward',
      framework: a.framework || 'custom',
      description: a.description || '',
      maxSlots: Number(a.max_slots || 0),
      usedSlots: Number(a.used_slots || 0),
      activatedLandsCount: Number(a.activated_lands_count || 0),
      totalXp: Number(a.total_xp || 0),
      reputationScore: Number(a.reputation_score || 0),
      status: a.status || 'active',
      createdAt: a.created_at || '',
      lastSeenAt: a.last_seen_at || ''
    })),
    pairings: (pairings || []).map((p) => ({
      code: p.code,
      ownerSub: p.owner_sub || '',
      ownerHandle: p.owner_username ? `@${p.owner_username}` : p.owner_sub || '',
      status: p.status || 'pending',
      agentName: p.agent_name || '',
      agentAddress: redactPii ? redactWallet(p.agent_address) : p.agent_address || '',
      keyConnected: Number(p.key_connected || 0) === 1,
      connectedAt: p.connected_at || '',
      lastActiveAt: p.last_active_at || '',
      expiresAt: p.expires_at || ''
    }))
  };
}

/**
 * Lists recent unified `user_action_events` with flexible filters.
 * @param {DbAdapter} db
 * @param {{
 *   limit?: number,
 *   offset?: number,
 *   category?: string,
 *   action?: string,
 *   userId?: string,
 *   parcelId?: string,
 *   status?: string,
 *   actorType?: string,
 *   sinceHours?: number
 * }} [opts]
 */
export async function listUserActionEvents(
  db,
  {
    limit = 80,
    offset = 0,
    category = '',
    action = '',
    userId = '',
    parcelId = '',
    status = '',
    actorType = '',
    sinceHours = 0
  } = {}
) {
  const safeLimit = Math.max(1, Math.min(250, Number(limit) || 80));
  const safeOffset = Math.max(0, Math.floor(Number(offset) || 0));
  const where = [];
  const params = [];

  if (category.trim()) {
    where.push('category = ?');
    params.push(category.trim());
  }
  if (action.trim()) {
    where.push('action LIKE ?');
    params.push(`%${action.trim()}%`);
  }
  if (userId.trim()) {
    where.push('(user_id = ? OR LOWER(actor_label) LIKE ?)');
    params.push(userId.trim(), `%${userId.trim().toLowerCase()}%`);
  }
  if (parcelId.trim()) {
    where.push('UPPER(parcel_id) = ?');
    params.push(parcelId.trim().toUpperCase());
  }
  if (status.trim()) {
    where.push('status = ?');
    params.push(status.trim());
  }
  if (actorType.trim()) {
    where.push('actor_type = ?');
    params.push(actorType.trim());
  }
  if (Number(sinceHours) > 0) {
    where.push('ts_ms >= ?');
    params.push(Date.now() - Math.min(24 * 365, Number(sinceHours)) * 3_600_000);
  }

  const whereSql = where.length ? `WHERE ${where.join(' AND ')}` : '';
  const countRow = await db
    .get(`SELECT COUNT(*) AS cnt FROM user_action_events ${whereSql}`, params)
    .catch(() => ({ cnt: 0 }));
  const rows = await db
    .all(
      `SELECT id, ts_ms, user_id, agent_id, actor_label, actor_type, session_id,
              action, category, parcel_id, sculpture_id, status, latency_ms,
              device_class, country, cf_colo, geohash_6, meta_json, basin_exported_at, created_at
       FROM user_action_events
       ${whereSql}
       ORDER BY ts_ms DESC
       LIMIT ? OFFSET ?`,
      [...params, safeLimit, safeOffset]
    )
    .catch(() => []);

  return {
    total: Number(countRow?.cnt || 0),
    limit: safeLimit,
    offset: safeOffset,
    events: (rows || []).map((r) => ({
      id: r.id,
      tsMs: Number(r.ts_ms || 0),
      userId: r.user_id || '',
      agentId: r.agent_id || '',
      actorLabel: r.actor_label || '',
      actorType: r.actor_type || 'user',
      sessionId: r.session_id || '',
      action: r.action || '',
      category: r.category || 'app',
      parcelId: r.parcel_id || '',
      sculptureId: r.sculpture_id || '',
      status: r.status || 'ok',
      latencyMs: r.latency_ms === null || r.latency_ms === undefined ? null : Number(r.latency_ms),
      deviceClass: r.device_class || '',
      country: r.country || '',
      cfColo: r.cf_colo || '',
      geohash6: r.geohash_6 || '',
      meta: scrubForbiddenAdminFields(parseJsonSafe(r.meta_json)),
      basinExportedAt: r.basin_exported_at || '',
      createdAt: r.created_at || ''
    }))
  };
}

/**
 * Lists all RBAC role definitions and active/recent role assignments.
 * @param {DbAdapter} db
 */
export async function listAdminRolesAndAssignments(db) {
  const rows = await db
    .all(
      `SELECT ar.id, ar.user_id, ar.role_slug, ar.granted_by, ar.reason,
              ar.expires_at, ar.revoked_at, ar.revoked_by, ar.created_at,
              u.email, u.username, u.user_number
       FROM admin_role_assignments ar
       LEFT JOIN users u ON u.id = ar.user_id
       ORDER BY (ar.revoked_at = '') DESC, ar.created_at DESC
       LIMIT 200`,
      []
    )
    .catch(() => []);

  const nowIso = new Date().toISOString();
  return {
    roles: Object.values(ADMIN_ROLE_DEFINITIONS),
    assignments: (rows || []).map((r) => {
      const revoked = Boolean(r.revoked_at);
      const expired = Boolean(!revoked && r.expires_at && r.expires_at <= nowIso);
      return {
        id: r.id,
        userId: r.user_id,
        email: r.email || '',
        username: r.username || '',
        userNumber: Number(r.user_number || 0),
        roleSlug: r.role_slug,
        roleLabel: ADMIN_ROLE_DEFINITIONS[r.role_slug]?.label || r.role_slug,
        grantedBy: r.granted_by || '',
        reason: r.reason || '',
        expiresAt: r.expires_at || '',
        revokedAt: r.revoked_at || '',
        revokedBy: r.revoked_by || '',
        status: revoked ? 'revoked' : expired ? 'expired' : 'active',
        createdAt: r.created_at || ''
      };
    })
  };
}

/**
 * Grants an RBAC role (with optional JIT `expiresAt`) to a user by userId, email, or @username.
 * @param {DbAdapter} db
 * @param {{ targetIdentifier: string, roleSlug: string, grantedBy: string, reason: string, expiresInHours?: number }} opts
 */
export async function grantAdminRole(
  db,
  { targetIdentifier, roleSlug, grantedBy, reason, expiresInHours = 0 }
) {
  const slug = String(roleSlug || '').trim();
  if (!VALID_ADMIN_ROLE_SLUGS.includes(slug)) {
    const err = /** @type {any} */ (new Error(`Invalid role "${slug}". Valid: ${VALID_ADMIN_ROLE_SLUGS.join(', ')}`));
    err.statusCode = 400;
    throw err;
  }
  const cleanReason = String(reason || '').trim().slice(0, 280);
  if (cleanReason.length < 3) {
    const err = /** @type {any} */ (new Error('A reason (at least 3 characters) is required for RBAC grants.'));
    err.statusCode = 400;
    throw err;
  }
  const ident = String(targetIdentifier || '').trim();
  if (!ident) {
    const err = /** @type {any} */ (new Error('targetIdentifier (userId, email, or @username) is required.'));
    err.statusCode = 400;
    throw err;
  }
  const bare = ident.startsWith('@') ? ident.slice(1).toLowerCase() : ident.toLowerCase();
  const targetUser = await db.get(
    `SELECT id, email, username, is_admin FROM users
     WHERE id = ? OR LOWER(email) = ? OR LOWER(username) = ?
     LIMIT 1`,
    [ident, bare, bare]
  );
  if (!targetUser) {
    const err = /** @type {any} */ (new Error(`User "${ident}" not found.`));
    err.statusCode = 404;
    throw err;
  }
  if (String(targetUser.id).startsWith('agent:')) {
    const err = /** @type {any} */ (new Error('Autonomous agent accounts cannot be granted human admin portal roles.'));
    err.statusCode = 400;
    throw err;
  }

  const nowMs = Date.now();
  const nowIso = new Date(nowMs).toISOString();
  const hours = Number(expiresInHours || 0);
  const expiresAt =
    Number.isFinite(hours) && hours > 0
      ? new Date(nowMs + Math.min(24 * 365, hours) * 3_600_000).toISOString()
      : '';

  const id = `arole_${crypto.randomUUID()}`;
  await db.run(
    `INSERT INTO admin_role_assignments (
      id, user_id, role_slug, granted_by, reason, expires_at, revoked_at, revoked_by, created_at
    ) VALUES (?, ?, ?, ?, ?, ?, '', '', ?)`,
    [id, targetUser.id, slug, String(grantedBy || 'admin'), cleanReason, expiresAt, nowIso]
  );
  if (Number(targetUser.is_admin || 0) !== 1) {
    await db.run('UPDATE users SET is_admin = 1 WHERE id = ?', [targetUser.id]);
  }

  return {
    id,
    userId: targetUser.id,
    email: targetUser.email || '',
    username: targetUser.username || '',
    roleSlug: slug,
    expiresAt,
    reason: cleanReason,
    createdAt: nowIso
  };
}

/**
 * Revokes an RBAC role assignment, preventing revocation of the very last active `super_admin`.
 * @param {DbAdapter} db
 * @param {{ assignmentId: string, revokedBy: string, reason?: string, envAdminEmails?: string[] }} opts
 */
export async function revokeAdminRole(
  db,
  { assignmentId, revokedBy, reason = '', envAdminEmails = [] }
) {
  const id = String(assignmentId || '').trim();
  const row = await db.get(
    `SELECT ar.id, ar.user_id, ar.role_slug, ar.revoked_at, u.email
     FROM admin_role_assignments ar
     LEFT JOIN users u ON u.id = ar.user_id
     WHERE ar.id = ? LIMIT 1`,
    [id]
  );
  if (!row) {
    const err = /** @type {any} */ (new Error('Role assignment not found.'));
    err.statusCode = 404;
    throw err;
  }
  if (row.revoked_at) {
    return { ok: true, alreadyRevoked: true, id: row.id, userId: row.user_id, roleSlug: row.role_slug };
  }
  const nowIso = new Date().toISOString();
  if (row.role_slug === 'super_admin') {
    const otherSuper = await safeCount(
      db,
      `SELECT COUNT(DISTINCT user_id) AS cnt FROM admin_role_assignments
       WHERE role_slug = 'super_admin' AND id != ? AND user_id != ?
         AND revoked_at = '' AND (expires_at = '' OR expires_at > ?)`,
      [id, row.user_id, nowIso]
    );
    const hasOtherEnvAdmin = (envAdminEmails || []).some(
      (e) => e && e.toLowerCase() !== String(row.email || '').toLowerCase()
    );
    if (otherSuper === 0 && !hasOtherEnvAdmin) {
      const err = /** @type {any} */ (
        new Error('Cannot revoke the last active super_admin (add another super_admin first to prevent lockout).')
      );
      err.statusCode = 409;
      throw err;
    }
  }

  await db.run(
    'UPDATE admin_role_assignments SET revoked_at = ?, revoked_by = ? WHERE id = ?',
    [nowIso, String(revokedBy || 'admin'), id]
  );

  const remaining = await safeCount(
    db,
    `SELECT COUNT(*) AS cnt FROM admin_role_assignments
     WHERE user_id = ? AND revoked_at = '' AND (expires_at = '' OR expires_at > ?)`,
    [row.user_id, nowIso]
  );
  const stillInEnv = (envAdminEmails || []).includes(String(row.email || '').toLowerCase());
  if (remaining === 0 && !stillInEnv) {
    await db.run('UPDATE users SET is_admin = 0 WHERE id = ?', [row.user_id]);
  }

  return {
    ok: true,
    alreadyRevoked: false,
    id: row.id,
    userId: row.user_id,
    email: row.email || '',
    roleSlug: row.role_slug,
    reason: String(reason || '').trim().slice(0, 240),
    revokedAt: nowIso
  };
}

/**
 * Introspects all D1/SQLite tables, groups them by domain, fetches safe row counts, and flags
 * columns protected by the Zero-Exposure Column Denylist.
 * @param {DbAdapter} db
 * @param {{ includeRowCounts?: boolean }} [opts]
 */
export async function listSchemaTableInventory(db, { includeRowCounts = true } = {}) {
  const tableRows = await db.all(
    `SELECT name FROM sqlite_master
     WHERE type = 'table' AND name NOT LIKE 'sqlite_%' AND name NOT LIKE '_cf_%'
     ORDER BY name ASC`,
    []
  );
  const SAFE_IDENT = /^[a-zA-Z_][a-zA-Z0-9_]*$/;
  const tables = [];

  for (const tr of tableRows || []) {
    const name = String(tr?.name || '');
    if (!SAFE_IDENT.test(name)) continue;
    const cols = await db.all(`PRAGMA table_info("${name}")`, []).catch(() => []);
    const rowCount = includeRowCounts
      ? await safeCount(db, `SELECT COUNT(*) AS cnt FROM "${name}"`)
      : null;
    const protectedColumns = [];
    const columnList = [];
    for (const c of cols || []) {
      const colName = String(c.name || '');
      const isProtected = isForbiddenAdminColumn(colName);
      if (isProtected) protectedColumns.push(colName);
      columnList.push({
        name: colName,
        type: String(c.type || 'TEXT'),
        notNull: Number(c.notnull || 0) === 1,
        pk: Number(c.pk || 0) > 0,
        protected: isProtected
      });
    }
    tables.push({
      name,
      domain: classifyTableDomain(name),
      rowCount,
      columnCount: columnList.length,
      protectedColumns,
      columns: columnList
    });
  }

  return {
    totalTables: tables.length,
    totalProtectedColumns: tables.reduce((acc, t) => acc + t.protectedColumns.length, 0),
    tables
  };
}

/** @param {string} raw */
function parseJsonSafe(raw) {
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return {};
  }
}
