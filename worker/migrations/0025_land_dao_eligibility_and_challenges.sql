-- 0025: Land DAO eligibility milestone notifications & single-use activation CAPTCHA challenges
CREATE TABLE IF NOT EXISTS land_dao_eligibility_state (
  parcel_id TEXT PRIMARY KEY,
  last_eligible_count INTEGER NOT NULL DEFAULT 0,
  last_notified_threshold INTEGER NOT NULL DEFAULT 0,
  dismissed_threshold INTEGER NOT NULL DEFAULT 0,
  wait_target_threshold INTEGER NOT NULL DEFAULT 0,
  last_notified_at TEXT NOT NULL DEFAULT '',
  dismissed_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_dao_eligibility_updated
  ON land_dao_eligibility_state (updated_at DESC);

CREATE TABLE IF NOT EXISTS dao_activation_challenges (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  answer_hash TEXT NOT NULL,
  pow_prefix TEXT NOT NULL,
  pow_difficulty INTEGER NOT NULL DEFAULT 3,
  attempts INTEGER NOT NULL DEFAULT 0,
  expires_at TEXT NOT NULL,
  used_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_dao_challenges_user_parcel
  ON dao_activation_challenges (user_sub, parcel_id, created_at DESC);
