-- 0030: Persist bookmarked / starred Virtual Lands per user so users can
-- star lands from nearby-land notifications, view and manage their starred
-- lands on their public profile, and let their paired AI agent update them.
CREATE TABLE IF NOT EXISTS user_starred_lands (
  user_sub TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  starred_via TEXT NOT NULL DEFAULT 'ui',
  starred_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_sub, parcel_id)
);

CREATE INDEX IF NOT EXISTS idx_user_starred_lands_user
  ON user_starred_lands (user_sub, starred_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_starred_lands_parcel
  ON user_starred_lands (parcel_id);
