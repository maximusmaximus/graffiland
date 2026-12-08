-- 0027_admin_god_mode.sql: Phase 1 God-Mode Admin Portal tables (idempotent, zero-downtime).
-- Adds fine-grained RBAC roles & assignments (safely backfilling existing non-dev admins so
-- locking down ADMIN_EMAILS never locks out operators), Passkey step-up elevation sessions,
-- tamper-evident hash-chained admin_audit_log, and unified user_action_events (with Basin
-- export checkpoint column for Cloudflare Basin Pipelines / R2 Iceberg archival).

CREATE TABLE IF NOT EXISTS admin_roles (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_system INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO admin_roles (slug, label, description, permissions_json, is_system) VALUES
  (
    'super_admin',
    'Super Admin (God Mode)',
    'Full platform control including RBAC management, kill switches, destructive actions, and step-up PII exports.',
    '["*"]',
    1
  ),
  (
    'ops_admin',
    'Operations Admin',
    'Operational telemetry, moderation, land freeze/OG cache purge, stuck queue rescue, R2 offload, and kill switches.',
    '["admin:read","admin:users:read","admin:lands:read","admin:lands:write","admin:moderate","admin:queue:rescue","admin:media:offload","admin:agents:read","admin:actions:read","admin:schema:read","admin:audit:read","admin:ops_mcp:read","admin:flags:kill_switch"]',
    1
  ),
  (
    'feature_manager',
    'Feature Manager',
    'Manages user feature groups, dynamic cohorts, and progressive rollouts.',
    '["admin:read","admin:users:read","admin:actions:read","admin:flags:read","admin:flags:write","admin:groups:write"]',
    1
  ),
  (
    'trust_safety',
    'Trust & Safety',
    'Moderation of sculptures, abuse strikes, 24h mutes, cooldown clearing, and land freezing.',
    '["admin:read","admin:users:read","admin:lands:read","admin:lands:write","admin:moderate","admin:agents:read","admin:actions:read","admin:audit:read"]',
    1
  ),
  (
    'analyst_readonly',
    'Analyst (Read-Only)',
    'Read-only access to aggregate stats, schema inventory, redacted user/action streams, and Ops MCP queries.',
    '["admin:read","admin:users:read_redacted","admin:lands:read","admin:agents:read","admin:actions:read","admin:schema:read","admin:ops_mcp:read"]',
    1
  ),
  (
    'support_agent',
    'Support Agent',
    'Single-user lookup, cooldown clearing, and stuck pending signature request rescue.',
    '["admin:read","admin:users:read","admin:lands:read","admin:moderate:clear","admin:queue:rescue","admin:actions:read"]',
    1
  );

CREATE TABLE IF NOT EXISTS admin_role_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role_slug TEXT NOT NULL,
  granted_by TEXT NOT NULL DEFAULT 'system',
  reason TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  revoked_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (role_slug) REFERENCES admin_roles(slug)
);

CREATE INDEX IF NOT EXISTS idx_admin_role_assign_user
  ON admin_role_assignments (user_id, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_admin_role_assign_role
  ON admin_role_assignments (role_slug, revoked_at);

-- Zero-lockout backfill: preserve existing non-dev production admins as super_admin in RBAC
-- so removing the hardcoded ADMIN_EMAILS fallback never demotes an active operator on re-login.
INSERT OR IGNORE INTO admin_role_assignments (
  id, user_id, role_slug, granted_by, reason, expires_at, revoked_at, revoked_by, created_at
)
SELECT
  'backfill-super-' || u.id,
  u.id,
  'super_admin',
  'migration:0027',
  'Backfilled from legacy users.is_admin = 1 during Phase 1 RBAC migration',
  '',
  '',
  '',
  strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
FROM users u
WHERE u.is_admin = 1
  AND LOWER(TRIM(COALESCE(u.email, ''))) != 'admin@graffiland.local';

CREATE TABLE IF NOT EXISTS admin_step_up_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'elevated',
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_step_up_user_exp
  ON admin_step_up_sessions (user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT NOT NULL DEFAULT '',
  actor_email TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'human',
  actor_role TEXT NOT NULL DEFAULT '',
  access_mode TEXT NOT NULL DEFAULT 'session',
  step_up_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  before_json TEXT NOT NULL DEFAULT '',
  after_json TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  row_count INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NOT NULL DEFAULT '',
  cf_colo TEXT NOT NULL DEFAULT '',
  prev_hash TEXT NOT NULL DEFAULT 'GENESIS',
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_log (created_at DESC, seq DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_actor
  ON admin_audit_log (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_action
  ON admin_audit_log (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_target
  ON admin_audit_log (target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_action_events (
  id TEXT PRIMARY KEY,
  ts_ms INTEGER NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  actor_label TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'user',
  session_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'app',
  parcel_id TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  latency_ms REAL DEFAULT NULL,
  device_class TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  cf_colo TEXT NOT NULL DEFAULT '',
  geohash_6 TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  basin_exported_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_action_events_ts
  ON user_action_events (ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_user_ts
  ON user_action_events (user_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_parcel_ts
  ON user_action_events (parcel_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_cat_ts
  ON user_action_events (category, action, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_basin
  ON user_action_events (basin_exported_at, ts_ms ASC);
