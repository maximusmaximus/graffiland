-- 0023: Persist tried auto-released feature IDs per user across devices so
-- dynamic Feature Rating scores sync seamlessly between phone and desktop.
CREATE TABLE IF NOT EXISTS user_tried_features (
  user_sub TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  first_tried_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'whats_new',
  PRIMARY KEY (user_sub, feature_id)
);

CREATE INDEX IF NOT EXISTS idx_user_tried_features_user
  ON user_tried_features (user_sub, first_tried_at DESC);
