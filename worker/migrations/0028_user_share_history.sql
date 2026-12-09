-- 0028: Persist user Share Hub "Previously Shared" history across devices
-- so signed-in users see the same recent shared lands, models, and profiles
-- on phone and desktop.
CREATE TABLE IF NOT EXISTS user_share_history (
  user_sub TEXT NOT NULL,
  url_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page',
  title TEXT NOT NULL DEFAULT 'SPRAY.LAND',
  subtitle TEXT NOT NULL DEFAULT '',
  share_url TEXT NOT NULL,
  preview_image_url TEXT NOT NULL DEFAULT '',
  parcel_id TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  last_platform TEXT NOT NULL DEFAULT 'copy',
  share_count INTEGER NOT NULL DEFAULT 1,
  shared_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_sub, url_key)
);

CREATE INDEX IF NOT EXISTS idx_user_share_history_user
  ON user_share_history (user_sub, shared_at_ms DESC);
