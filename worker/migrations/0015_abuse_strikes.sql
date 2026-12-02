-- 0015_abuse_strikes.sql: Progressive slowdown strikes, cooldowns, duplicate-content hashes,
-- micro-PoW single-use nonces, and SHA-256 media upload deduplication (idempotent, zero-downtime).

CREATE TABLE IF NOT EXISTS abuse_strikes (
  actor_key TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL DEFAULT 'user',
  user_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  strikes INTEGER NOT NULL DEFAULT 0,
  total_violations INTEGER NOT NULL DEFAULT 0,
  last_strike_at TEXT NOT NULL DEFAULT '',
  cooldown_until TEXT NOT NULL DEFAULT '',
  last_reason TEXT NOT NULL DEFAULT '',
  last_scope TEXT NOT NULL DEFAULT '',
  manual_mute_until TEXT NOT NULL DEFAULT '',
  ticker_suppressed INTEGER NOT NULL DEFAULT 0,
  admin_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_level
  ON abuse_strikes (strikes DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_cooldown
  ON abuse_strikes (cooldown_until);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_user
  ON abuse_strikes (user_id);

CREATE TABLE IF NOT EXISTS abuse_content_hashes (
  digest_key TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_content_hashes_exp
  ON abuse_content_hashes (expires_at);

CREATE TABLE IF NOT EXISTS abuse_action_timestamps (
  actor_scope_key TEXT PRIMARY KEY,
  last_action_at TEXT NOT NULL,
  burst_count INTEGER NOT NULL DEFAULT 0,
  burst_window_start INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS abuse_pow_used (
  challenge_id TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL,
  used_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_pow_used_exp
  ON abuse_pow_used (expires_at);

CREATE TABLE IF NOT EXISTS media_upload_hashes (
  actor_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  storage_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_key, scope, content_sha256)
);
