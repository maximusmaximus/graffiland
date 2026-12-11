-- PR A (8-Activity Master Spec): Per-user Activity progress, Profile Badge shelf,
-- server-verified Hidden Link unlocks, and jam-scoped Proposal links (3-pending cap).
-- Numbered 0034 to avoid colliding with open PRs (#299..#396, highest is 0033).

CREATE TABLE IF NOT EXISTS activity_user_progress (
  id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  state_json TEXT NOT NULL DEFAULT '{}',
  completed INTEGER NOT NULL DEFAULT 0,
  play_count INTEGER NOT NULL DEFAULT 0,
  completion_count INTEGER NOT NULL DEFAULT 0,
  replay_count INTEGER NOT NULL DEFAULT 0,
  last_played_at TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(activity_id, user_sub)
);

CREATE INDEX IF NOT EXISTS idx_activity_user_progress_user
  ON activity_user_progress (user_sub, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_user_progress_parcel
  ON activity_user_progress (parcel_id, activity_id);

CREATE TABLE IF NOT EXISTS activity_user_badges (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  activity_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  template_id TEXT NOT NULL DEFAULT '',
  badge_label TEXT NOT NULL,
  badge_description TEXT NOT NULL DEFAULT '',
  hud_theme TEXT NOT NULL DEFAULT 'neon',
  award_count INTEGER NOT NULL DEFAULT 1,
  verified_irl INTEGER NOT NULL DEFAULT 1,
  first_earned_at TEXT NOT NULL,
  last_earned_at TEXT NOT NULL,
  UNIQUE(user_sub, activity_id, badge_label)
);

CREATE INDEX IF NOT EXISTS idx_activity_user_badges_user
  ON activity_user_badges (user_sub, last_earned_at DESC);

CREATE TABLE IF NOT EXISTS entity_link_user_unlocks (
  id TEXT PRIMARY KEY,
  link_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  unlock_trigger_id TEXT NOT NULL DEFAULT '',
  activity_id TEXT NOT NULL DEFAULT '',
  unlocked_at TEXT NOT NULL,
  UNIQUE(link_id, user_sub)
);

CREATE INDEX IF NOT EXISTS idx_entity_link_user_unlocks_lookup
  ON entity_link_user_unlocks (parcel_id, user_sub);

CREATE TABLE IF NOT EXISTS activity_proposal_links (
  proposal_id TEXT PRIMARY KEY,
  activity_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  proposer_sub TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_activity_proposal_links_activity
  ON activity_proposal_links (activity_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_activity_proposal_links_proposer
  ON activity_proposal_links (activity_id, proposer_sub);
