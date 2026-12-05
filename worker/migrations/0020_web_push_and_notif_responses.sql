-- 0020_web_push_and_notif_responses.sql:
-- 1) W3C Web Push VAPID config + per-device user push subscriptions
-- 2) Per-user notification response tracking & 3-response browser push opt-in prompt status

CREATE TABLE IF NOT EXISTS web_push_config (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  private_jwk TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT 'mailto:notifications@spray.land',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_push_subscriptions (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_pushed_at TEXT NOT NULL DEFAULT '',
  fail_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_user_push_subs_user_updated
  ON user_push_subscriptions (user_sub, updated_at DESC);
