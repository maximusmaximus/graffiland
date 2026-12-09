-- 0028_admin_internal_notes.sql: Admin-only internal notes & profile metadata for Users and Lands.
-- Strictly invisible to regular users, public APIs, and read-only Ops MCP bot tokens.
-- Soft-deleted notes preserve `deleted_at` / `deleted_by` for forensic integrity alongside `admin_audit_log`.

CREATE TABLE IF NOT EXISTS admin_internal_notes (
  id TEXT PRIMARY KEY,
  target_type TEXT NOT NULL CHECK (target_type IN ('user', 'land')),
  target_id TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'general',
  severity TEXT NOT NULL DEFAULT 'info',
  body TEXT NOT NULL,
  tags_json TEXT NOT NULL DEFAULT '[]',
  pinned INTEGER NOT NULL DEFAULT 0,
  author_user_id TEXT NOT NULL,
  author_email TEXT NOT NULL DEFAULT '',
  author_username TEXT NOT NULL DEFAULT '',
  author_role TEXT NOT NULL DEFAULT '',
  edited_at TEXT NOT NULL DEFAULT '',
  deleted_at TEXT NOT NULL DEFAULT '',
  deleted_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_notes_target
  ON admin_internal_notes (target_type, target_id, deleted_at, pinned DESC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_notes_author
  ON admin_internal_notes (author_user_id, created_at DESC);

CREATE TABLE IF NOT EXISTS admin_profile_metadata (
  target_type TEXT NOT NULL CHECK (target_type IN ('user', 'land')),
  target_id TEXT NOT NULL,
  flag_status TEXT NOT NULL DEFAULT 'normal',
  tags_json TEXT NOT NULL DEFAULT '[]',
  internal_summary TEXT NOT NULL DEFAULT '',
  updated_by TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (target_type, target_id)
);

CREATE INDEX IF NOT EXISTS idx_admin_profile_meta_flag
  ON admin_profile_metadata (target_type, flag_status, updated_at DESC);
