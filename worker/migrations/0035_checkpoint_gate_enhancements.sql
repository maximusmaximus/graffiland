-- Migration 0035: Spatial Checkpoint gate enhancements for Activities 06-08
-- 1. checkpoint_group_options: 15-min Physical Key arming TTL, optional shared team relay,
--    leaderboard opt-in toggle, and GPS-only 2D ground shadow-ring fallback toggle.
-- 2. checkpoint_circuit_leaderboard: Top-10 IRL-verified completion times (no preview_sim,
--    no 2D shadow-ring fallback, no AI agents).
-- 3. checkpoint_external_contributions: cumulative direct-add counts on open_direct Lands
--    (caps external non-owner humans & AI agents at 50/batch and 200 cumulative per Land
--    before auto-routing larger additions into the typed checkpoint proposal queue).

CREATE TABLE IF NOT EXISTS checkpoint_group_options (
  group_id TEXT PRIMARY KEY,
  arming_ttl_sec INTEGER NOT NULL DEFAULT 900,
  shared_team_relay INTEGER NOT NULL DEFAULT 0,
  leaderboard_enabled INTEGER NOT NULL DEFAULT 1,
  allow_gps_2d_shadow_fallback INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checkpoint_circuit_leaderboard (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  activity_id TEXT NOT NULL DEFAULT '',
  parcel_id TEXT NOT NULL,
  actor_sub TEXT NOT NULL,
  display_handle TEXT NOT NULL DEFAULT '',
  is_public_profile INTEGER NOT NULL DEFAULT 1,
  stage1_ms INTEGER NOT NULL DEFAULT 0,
  stage2_ms INTEGER NOT NULL DEFAULT 0,
  total_ms INTEGER NOT NULL,
  proof_hash TEXT NOT NULL DEFAULT '',
  run_number INTEGER NOT NULL DEFAULT 1,
  verified_irl INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(group_id, actor_sub)
);

CREATE INDEX IF NOT EXISTS idx_cp_leaderboard_group_time
  ON checkpoint_circuit_leaderboard (group_id, total_ms ASC, updated_at ASC);

CREATE INDEX IF NOT EXISTS idx_cp_leaderboard_parcel
  ON checkpoint_circuit_leaderboard (parcel_id, group_id, total_ms ASC);

CREATE TABLE IF NOT EXISTS checkpoint_external_contributions (
  parcel_id TEXT NOT NULL,
  actor_sub TEXT NOT NULL,
  added_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (parcel_id, actor_sub)
);
