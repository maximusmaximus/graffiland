-- 0033_ux_agent_governance.sql
-- Target: Cloudflare D1 / SQLite (matches 0027_admin_god_mode.sql conventions:
--         TEXT ISO-8601 UTC timestamps, '' sentinel for unset timestamps, INTEGER booleans, idempotent DDL).
-- Namespace: ux_agent_* & ux_feedback_* — strictly isolated from self-registered EIP-191 land stewards
--            (`agent_accounts`) and on-land edit queues (`proposal_queue`).
-- Audit log: Reuses the existing tamper-evident SHA-256 hash-chained `admin_audit_log` table via
--            `recordAdminAuditEvent()` in `shared/adminSecurity.mjs` (actor_type = 'ux_agent').

CREATE TABLE IF NOT EXISTS ux_agent_global_guardrails (
  id                          INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  global_paused               INTEGER NOT NULL DEFAULT 0 CHECK (global_paused IN (0, 1)),
  global_paused_reason        TEXT NOT NULL DEFAULT '',
  global_paused_by_user_id    TEXT NOT NULL DEFAULT '',
  global_paused_at            TEXT NOT NULL DEFAULT '',
  min_skill_version           TEXT NOT NULL DEFAULT '1.0.0',
  max_access_token_ttl_sec    INTEGER NOT NULL DEFAULT 900 CHECK (max_access_token_ttl_sec BETWEEN 60 AND 900),
  max_grant_ttl_days          INTEGER NOT NULL DEFAULT 90 CHECK (max_grant_ttl_days BETWEEN 1 AND 180),
  k_anonymity_floor           INTEGER NOT NULL DEFAULT 10 CHECK (k_anonymity_floor >= 5),
  fleet_max_open_draft_prs    INTEGER NOT NULL DEFAULT 5 CHECK (fleet_max_open_draft_prs BETWEEN 0 AND 25),
  tier1_max_changed_lines     INTEGER NOT NULL DEFAULT 300 CHECK (tier1_max_changed_lines BETWEEN 10 AND 1000),
  tier1_max_changed_files     INTEGER NOT NULL DEFAULT 6 CHECK (tier1_max_changed_files BETWEEN 1 AND 25),
  repo_visibility             TEXT NOT NULL DEFAULT 'private' CHECK (repo_visibility IN ('private', 'public')),
  global_path_denylist_json   TEXT NOT NULL DEFAULT '["contracts/**","shared/*Auth*","shared/*Crypto*","shared/*Security*","shared/admin*","shared/uxAgent*","shared/dao*","shared/transfer*","shared/payout*","shared/marketplaceService.mjs","shared/passkeyService.mjs","shared/pinService.mjs","shared/chainRpc.mjs","shared/abuseGuard.mjs","shared/webBotAuth.mjs","server/services/auth.mjs","server/services/blockchain.mjs","server/services/wallet.mjs","server/services/pol.mjs","client/src/admin/**","client/src/components/AdminPanel.jsx","client/src/components/ConsensusKeyModal.jsx","client/src/components/DaoConversionWizardModal.jsx","client/src/utils/chatCrypto.js","client/src/utils/passkeyClient.js","client/src/utils/transferValidation.js","client/src/utils/abusePow.js","worker/wrangler.toml","worker/schema.sql","worker/migrations/**","worker/src/crypto.js",".github/workflows/**","scripts/dr-*","scripts/replay-mainnet*","package.json","package-lock.json","**/.env*","**/.dev.vars*"]' CHECK (json_valid(global_path_denylist_json)),
  alert_config_json           TEXT NOT NULL DEFAULT '{"email":true,"slack":false,"webhook":false}' CHECK (json_valid(alert_config_json)),
  updated_by_user_id          TEXT NOT NULL DEFAULT '',
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ux_agent_principals (
  id                  TEXT PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 3 AND 48 AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*'),
  display_name        TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 80),
  agent_type          TEXT NOT NULL CHECK (agent_type IN ('ci', 'ide', 'mcp_client', 'custom')),
  vendor_or_runtime   TEXT NOT NULL CHECK (length(trim(vendor_or_runtime)) BETWEEN 2 AND 100),
  owner_user_id       TEXT NOT NULL,
  owner_active        INTEGER NOT NULL DEFAULT 1 CHECK (owner_active IN (0, 1)),
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'paused_owner_departed', 'expired', 'revoked')),
  status_reason       TEXT NOT NULL DEFAULT '',
  purpose             TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 10 AND 1000),
  cf_access_client_id TEXT NOT NULL DEFAULT '',
  allowed_cidrs_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_cidrs_json)),
  last_skill_version  TEXT NOT NULL DEFAULT '',
  last_active_at      TEXT NOT NULL DEFAULT '',
  next_review_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days')),
  created_by_user_id  TEXT NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_principals_owner
  ON ux_agent_principals (owner_user_id, status);

CREATE INDEX IF NOT EXISTS idx_ux_agent_principals_status
  ON ux_agent_principals (status, next_review_at);

CREATE TABLE IF NOT EXISTS ux_agent_credentials (
  id                    TEXT PRIMARY KEY,
  agent_id              TEXT NOT NULL,
  label                 TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 60),
  auth_method           TEXT NOT NULL CHECK (auth_method IN ('cf_service_token', 'oidc_federation', 'private_key_jwt', 'oauth_device', 'hashed_secret')),
  client_id             TEXT DEFAULT NULL UNIQUE,
  key_fingerprint       TEXT NOT NULL DEFAULT '',
  oidc_issuer           TEXT NOT NULL DEFAULT '',
  oidc_subject_pattern  TEXT NOT NULL DEFAULT '',
  public_key_jwk        TEXT NOT NULL DEFAULT '',
  jwks_uri              TEXT NOT NULL DEFAULT '',
  secret_hash           TEXT NOT NULL DEFAULT '',
  created_by_user_id    TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at          TEXT NOT NULL DEFAULT '',
  expires_at            TEXT NOT NULL,
  revoked_by_user_id    TEXT NOT NULL DEFAULT '',
  revoked_at            TEXT NOT NULL DEFAULT '',
  revoke_reason         TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > created_at),
  CHECK (
    (auth_method = 'cf_service_token' AND client_id IS NOT NULL AND secret_hash = '') OR
    (auth_method = 'oidc_federation'  AND oidc_issuer != '' AND oidc_subject_pattern != '' AND secret_hash = '') OR
    (auth_method = 'private_key_jwt'  AND (public_key_jwk != '' OR jwks_uri != '') AND key_fingerprint != '' AND secret_hash = '') OR
    (auth_method = 'oauth_device'     AND client_id IS NOT NULL AND secret_hash = '') OR
    (auth_method = 'hashed_secret'    AND client_id IS NOT NULL AND secret_hash != '')
  ),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_credentials_active
  ON ux_agent_credentials (agent_id, expires_at)
  WHERE revoked_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_grants (
  id                   TEXT PRIMARY KEY,
  agent_id             TEXT NOT NULL,
  role_preset          TEXT NOT NULL CHECK (role_preset IN ('analyst', 'strategist', 'ux_proposer', 'custom')),
  environment          TEXT NOT NULL DEFAULT 'staging' CHECK (environment IN ('staging', 'prod_aggregated')),
  scopes_json          TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array' AND json_array_length(scopes_json) > 0),
  allowed_repos_json   TEXT NOT NULL DEFAULT '["maximusmaximus/graffiland"]' CHECK (json_valid(allowed_repos_json)),
  path_allowlist_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(path_allowlist_json)),
  path_denylist_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(path_denylist_json)),
  allowed_views_json   TEXT NOT NULL DEFAULT '["ar_calibration_funnel","ar_hud_friction","user_action_summary","feature_adoption","status_probe_health"]' CHECK (json_valid(allowed_views_json)),
  max_lookback_days    INTEGER NOT NULL DEFAULT 30 CHECK (max_lookback_days BETWEEN 1 AND 90),
  k_anonymity_min      INTEGER NOT NULL DEFAULT 10 CHECK (k_anonymity_min >= 5),
  allow_raw_attach     INTEGER NOT NULL DEFAULT 0 CHECK (allow_raw_attach = 0),
  queries_per_day      INTEGER NOT NULL DEFAULT 200 CHECK (queries_per_day BETWEEN 1 AND 2000),
  max_open_prs         INTEGER NOT NULL DEFAULT 0 CHECK (max_open_prs BETWEEN 0 AND 10),
  max_rfcs_per_cycle   INTEGER NOT NULL DEFAULT 0 CHECK (max_rfcs_per_cycle BETWEEN 0 AND 10),
  granted_by_user_id   TEXT NOT NULL,
  step_up_id           TEXT NOT NULL DEFAULT '',
  granted_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at           TEXT NOT NULL,
  revoked_by_user_id   TEXT NOT NULL DEFAULT '',
  revoked_at           TEXT NOT NULL DEFAULT '',
  revoke_reason        TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > granted_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_grants_one_active
  ON ux_agent_grants (agent_id)
  WHERE revoked_at = '';

CREATE INDEX IF NOT EXISTS idx_ux_agent_grants_expires
  ON ux_agent_grants (expires_at)
  WHERE revoked_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_sessions (
  id                  TEXT PRIMARY KEY,
  agent_id            TEXT NOT NULL,
  credential_id       TEXT NOT NULL,
  jti                 TEXT NOT NULL UNIQUE,
  refresh_token_hash  TEXT DEFAULT NULL UNIQUE,
  ip_hash             TEXT NOT NULL DEFAULT '',
  cf_colo             TEXT NOT NULL DEFAULT '',
  client_version      TEXT NOT NULL DEFAULT '',
  skill_version       TEXT NOT NULL DEFAULT '',
  issued_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at          TEXT NOT NULL,
  revoked_by_user_id  TEXT NOT NULL DEFAULT '',
  revoked_at          TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > issued_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (credential_id) REFERENCES ux_agent_credentials(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_sessions_live
  ON ux_agent_sessions (agent_id, expires_at)
  WHERE revoked_at = '';

-- Single-use jti replay-prevention store for private_key_jwt and OIDC workload assertions.
CREATE TABLE IF NOT EXISTS ux_agent_used_assertions (
  jti_hash    TEXT PRIMARY KEY,
  agent_id    TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_used_assertions_exp
  ON ux_agent_used_assertions (expires_at);

-- Idempotent in-place RBAC backfill for existing D1 admin_roles rows (adds zero new rows).
-- super_admin already carries ["*"].
UPDATE admin_roles
SET permissions_json = json_insert(permissions_json, '$[#]', 'admin:ux_agents:read'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug IN ('ops_admin', 'trust_safety', 'analyst_readonly')
  AND json_valid(permissions_json)
  AND json_type(permissions_json) = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(admin_roles.permissions_json) WHERE value = 'admin:ux_agents:read'
  );

UPDATE admin_roles
SET permissions_json = json_insert(permissions_json, '$[#]', 'admin:ux_agents:kill_switch'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug = 'ops_admin'
  AND json_valid(permissions_json)
  AND json_type(permissions_json) = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(admin_roles.permissions_json) WHERE value = 'admin:ux_agents:kill_switch'
  );

CREATE TABLE IF NOT EXISTS ux_agent_query_receipts (
  receipt_id          TEXT PRIMARY KEY CHECK (receipt_id GLOB 'rcpt_*' AND length(receipt_id) >= 16),
  agent_id            TEXT NOT NULL,
  session_id          TEXT NOT NULL,
  view_name           TEXT NOT NULL,
  query_hash_sha256   TEXT NOT NULL,
  start_date          TEXT NOT NULL,
  end_date            TEXT NOT NULL,
  unique_users        INTEGER DEFAULT NULL,
  suppressed_buckets  INTEGER NOT NULL DEFAULT 0 CHECK (suppressed_buckets >= 0),
  signature_hex       TEXT NOT NULL,
  issued_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at          TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES ux_agent_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_receipts_agent_session
  ON ux_agent_query_receipts (agent_id, session_id, issued_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_ux_agent_receipts_no_update
  BEFORE UPDATE ON ux_agent_query_receipts
BEGIN
  SELECT RAISE(ABORT, 'ux_agent_query_receipts is append-only; UPDATE is prohibited');
END;

CREATE TRIGGER IF NOT EXISTS trg_ux_agent_receipts_no_delete
  BEFORE DELETE ON ux_agent_query_receipts
  WHEN OLD.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
BEGIN
  SELECT RAISE(ABORT, 'Cannot delete unexpired ux_agent_query_receipts row');
END;

CREATE TABLE IF NOT EXISTS ux_feedback_clusters (
  cluster_id               TEXT PRIMARY KEY,
  kind                     TEXT NOT NULL CHECK (kind IN ('bug', 'feature_request')),
  status                   TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'wontfix')),
  severity                 TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('blocker', 'major', 'minor', 'enhancement')),
  title_redacted           TEXT NOT NULL,
  summary_redacted         TEXT NOT NULL DEFAULT '',
  sources_json             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources_json)),
  external_refs_json       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(external_refs_json)),
  affected_routes_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_routes_json)),
  linked_feature_ids_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(linked_feature_ids_json)),
  samples_json             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(samples_json)),
  unique_reporters         INTEGER NOT NULL DEFAULT 1 CHECK (unique_reporters >= 1),
  total_mentions           INTEGER NOT NULL DEFAULT 1 CHECK (total_mentions >= 1),
  weighted_impact          REAL NOT NULL DEFAULT 1.0,
  injection_flag_detected  INTEGER NOT NULL DEFAULT 0 CHECK (injection_flag_detected IN (0, 1)),
  first_seen_at            TEXT NOT NULL,
  last_seen_at             TEXT NOT NULL,
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ux_feedback_clusters_rank
  ON ux_feedback_clusters (status, kind, weighted_impact DESC);

CREATE TABLE IF NOT EXISTS ux_agent_run_leases (
  id                TEXT PRIMARY KEY,
  agent_id          TEXT NOT NULL,
  cadence           TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'anomaly')),
  window_key        TEXT NOT NULL CHECK (length(window_key) BETWEEN 4 AND 48),
  outcome           TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'completed', 'partial', 'aborted_policy', 'failed', 'expired', 'revoked')),
  run_summary_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(run_summary_json)),
  acquired_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at        TEXT NOT NULL,
  released_at       TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > acquired_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_run_leases_active
  ON ux_agent_run_leases (cadence, window_key)
  WHERE released_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_cluster_claims (
  id           TEXT PRIMARY KEY,
  cluster_id   TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  lease_id     TEXT NOT NULL,
  claimed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at   TEXT NOT NULL,
  released_at  TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > claimed_at),
  FOREIGN KEY (cluster_id) REFERENCES ux_feedback_clusters(cluster_id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (lease_id) REFERENCES ux_agent_run_leases(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_cluster_claims_active
  ON ux_agent_cluster_claims (cluster_id)
  WHERE released_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_proposals (
  id                        TEXT PRIMARY KEY,
  agent_id                  TEXT NOT NULL,
  lease_id                  TEXT DEFAULT NULL,
  tier                      TEXT NOT NULL CHECK (tier IN ('tier1_pr', 'tier2_interface_rfc', 'tier3_feature_rfc')),
  repo                      TEXT NOT NULL DEFAULT 'maximusmaximus/graffiland',
  external_ref              TEXT NOT NULL,
  external_url              TEXT NOT NULL,
  branch_name               TEXT NOT NULL DEFAULT '',
  head_sha                  TEXT NOT NULL,
  title                     TEXT NOT NULL,
  affected_routes_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_routes_json)),
  cluster_ids_json          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cluster_ids_json)),
  query_receipt_ids_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_receipt_ids_json)),
  scoring_json              TEXT NOT NULL CHECK (json_valid(scoring_json)),
  priority_score            REAL NOT NULL CHECK (priority_score >= 0),
  evidence_user_count       INTEGER DEFAULT NULL,
  reopens_proposal_id       TEXT DEFAULT NULL,
  status                    TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ci_failed', 'in_review', 'merged', 'merged_with_edits', 'rejected', 'superseded', 'reverted')),
  ci_repair_attempts        INTEGER NOT NULL DEFAULT 0 CHECK (ci_repair_attempts BETWEEN 0 AND 2),
  rejection_reason          TEXT NOT NULL DEFAULT '' CHECK (rejection_reason IN ('', 'intentional_tradeoff', 'off_roadmap', 'insufficient_evidence', 'design_mismatch', 'duplicate', 'too_risky', 'noisy_nitpick')),
  rejection_note            TEXT NOT NULL DEFAULT '',
  post_ship_delta_7d_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_ship_delta_7d_json)),
  post_ship_delta_30d_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_ship_delta_30d_json)),
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at                TEXT NOT NULL DEFAULT '',
  merged_at                 TEXT NOT NULL DEFAULT '',
  CHECK (json_array_length(query_receipt_ids_json) > 0 OR json_array_length(cluster_ids_json) > 0),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE RESTRICT,
  FOREIGN KEY (lease_id) REFERENCES ux_agent_run_leases(id) ON DELETE SET NULL,
  FOREIGN KEY (reopens_proposal_id) REFERENCES ux_agent_proposals(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_proposals_agent_status
  ON ux_agent_proposals (agent_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ux_agent_access_requests (
  id                    TEXT PRIMARY KEY,
  requested_by_user_id  TEXT NOT NULL,
  target_agent_id       TEXT DEFAULT NULL,
  proposed_slug         TEXT NOT NULL DEFAULT '',
  proposed_display_name TEXT NOT NULL DEFAULT '',
  requested_grant_json  TEXT NOT NULL CHECK (json_valid(requested_grant_json)),
  justification         TEXT NOT NULL CHECK (length(trim(justification)) BETWEEN 10 AND 1500),
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
  reviewed_by_user_id   TEXT NOT NULL DEFAULT '',
  review_note           TEXT NOT NULL DEFAULT '',
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_at           TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (requested_by_user_id) REFERENCES users(id),
  FOREIGN KEY (target_agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_requests_pending
  ON ux_agent_access_requests (created_at ASC)
  WHERE status = 'pending';

CREATE VIEW IF NOT EXISTS v_ux_agent_access_matrix AS
SELECT
  p.id,
  p.slug,
  p.display_name,
  p.agent_type,
  p.vendor_or_runtime,
  p.owner_user_id,
  p.owner_active,
  p.status,
  p.status_reason,
  p.purpose,
  p.cf_access_client_id,
  p.last_skill_version,
  p.last_active_at,
  p.next_review_at,
  p.created_at,
  g.id AS grant_id,
  g.role_preset,
  g.environment,
  g.scopes_json,
  g.allowed_repos_json,
  g.path_allowlist_json,
  g.path_denylist_json,
  g.allowed_views_json,
  g.max_lookback_days,
  g.k_anonymity_min,
  g.queries_per_day,
  g.max_open_prs,
  g.max_rfcs_per_cycle,
  g.expires_at AS grant_expires_at,
  (SELECT COUNT(*) FROM ux_agent_sessions s
   WHERE s.agent_id = p.id
     AND s.revoked_at = ''
     AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS live_session_count,
  (SELECT COUNT(*) FROM ux_agent_proposals pr
   WHERE pr.agent_id = p.id
     AND pr.tier = 'tier1_pr'
     AND pr.status IN ('draft', 'ci_failed', 'in_review')) AS open_draft_pr_count,
  (SELECT COUNT(*) FROM admin_audit_log a
   WHERE a.actor_type = 'ux_agent'
     AND a.actor_user_id = p.id
     AND a.created_at >= strftime('%Y-%m-%dT00:00:00.000Z', 'now')) AS queries_today
FROM ux_agent_principals p
LEFT JOIN ux_agent_grants g
  ON g.agent_id = p.id AND g.revoked_at = '';

CREATE VIEW IF NOT EXISTS v_ux_agent_recertification_queue AS
SELECT
  m.*,
  (CASE WHEN m.status = 'paused_owner_departed' OR m.owner_active = 0 THEN 1 ELSE 0 END) AS flag_owner_departed,
  (CASE WHEN m.grant_expires_at IS NOT NULL AND m.grant_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days') THEN 1 ELSE 0 END) AS flag_expiring_soon,
  (CASE WHEN m.status = 'active' AND (m.last_active_at = '' OR m.last_active_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) THEN 1 ELSE 0 END) AS flag_inactive_30d,
  (CASE WHEN m.status = 'active' AND m.next_review_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') THEN 1 ELSE 0 END) AS flag_review_due
FROM v_ux_agent_access_matrix m
WHERE m.status IN ('active', 'paused_owner_departed')
  AND (
    m.owner_active = 0
    OR (m.grant_expires_at IS NOT NULL AND m.grant_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'))
    OR (m.status = 'active' AND (m.last_active_at = '' OR m.last_active_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')))
    OR (m.status = 'active' AND m.next_review_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );
