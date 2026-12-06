-- 0022_spatial_checkpoints.sql
-- SPRAY.LAND Framework Primitive 2.7: Spatial Checkpoints & Gate Courses.
-- Strictly additive migration for zero-downtime D1 deploys.
-- Unlimited checkpoints per Land/group via normalized pass rows & chunked batch inserts.

CREATE TABLE IF NOT EXISTS land_checkpoint_groups (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  activity_id TEXT NOT NULL DEFAULT '',
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  completion_mode TEXT NOT NULL DEFAULT 'all_any_order',
  required_count INTEGER NOT NULL DEFAULT 0,
  reset_window_sec INTEGER NOT NULL DEFAULT 0,
  repeatable INTEGER NOT NULL DEFAULT 0,
  cooldown_sec INTEGER NOT NULL DEFAULT 0,
  visibility TEXT NOT NULL DEFAULT 'visible',
  presence_mode TEXT NOT NULL DEFAULT 'gps_or_ar',
  max_speed_mps REAL NOT NULL DEFAULT 15.0,
  required_prerequisite_group_id TEXT NOT NULL DEFAULT '',
  on_complete_action_type TEXT NOT NULL DEFAULT 'notify',
  on_complete_target_id TEXT NOT NULL DEFAULT '',
  on_complete_payload_json TEXT NOT NULL DEFAULT '{}',
  checkpoint_count INTEGER NOT NULL DEFAULT 0,
  completion_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by_sub TEXT NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'landholder',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_groups_parcel
  ON land_checkpoint_groups (parcel_id, enabled, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_checkpoint_groups_activity
  ON land_checkpoint_groups (activity_id, enabled);

CREATE INDEX IF NOT EXISTS idx_checkpoint_groups_target
  ON land_checkpoint_groups (parcel_id, on_complete_action_type, on_complete_target_id);

CREATE TABLE IF NOT EXISTS land_checkpoints (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  label TEXT NOT NULL,
  hint TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#00f0ff',
  shape TEXT NOT NULL DEFAULT 'cylinder',
  dx REAL NOT NULL DEFAULT 0,
  dy REAL NOT NULL DEFAULT 0,
  dz REAL NOT NULL DEFAULT 0,
  radius_m REAL NOT NULL DEFAULT 2.0,
  width_m REAL NOT NULL DEFAULT 2.5,
  depth_m REAL NOT NULL DEFAULT 2.5,
  height_m REAL NOT NULL DEFAULT 3.0,
  yaw_deg REAL NOT NULL DEFAULT 0,
  one_way INTEGER NOT NULL DEFAULT 0,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  require_altitude_match INTEGER NOT NULL DEFAULT 0,
  cached_lat REAL NOT NULL DEFAULT 0,
  cached_lng REAL NOT NULL DEFAULT 0,
  on_pass_message TEXT NOT NULL DEFAULT '',
  on_pass_haptic_ms INTEGER NOT NULL DEFAULT 22,
  pass_count INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_checkpoints_group_order
  ON land_checkpoints (group_id, enabled, sort_order ASC, created_at ASC);

CREATE INDEX IF NOT EXISTS idx_land_checkpoints_parcel_geo
  ON land_checkpoints (parcel_id, enabled, cached_lat, cached_lng);

CREATE TABLE IF NOT EXISTS checkpoint_user_progress (
  id TEXT PRIMARY KEY,
  group_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  actor_sub TEXT NOT NULL,
  run_number INTEGER NOT NULL DEFAULT 1,
  passed_count INTEGER NOT NULL DEFAULT 0,
  required_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'in_progress',
  started_at TEXT NOT NULL,
  expires_at TEXT NOT NULL DEFAULT '',
  completed_at TEXT NOT NULL DEFAULT '',
  last_dx REAL,
  last_dy REAL,
  last_dz REAL,
  last_sample_at TEXT NOT NULL DEFAULT '',
  activation_executed INTEGER NOT NULL DEFAULT 0,
  activation_result_json TEXT NOT NULL DEFAULT '{}',
  completion_proof_hash TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  UNIQUE(group_id, actor_sub, run_number)
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_progress_actor
  ON checkpoint_user_progress (parcel_id, actor_sub, status, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_checkpoint_progress_group_actor
  ON checkpoint_user_progress (group_id, actor_sub, run_number DESC);

CREATE TABLE IF NOT EXISTS checkpoint_passes (
  id TEXT PRIMARY KEY,
  progress_id TEXT NOT NULL,
  group_id TEXT NOT NULL,
  checkpoint_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  actor_sub TEXT NOT NULL,
  pass_nonce TEXT NOT NULL UNIQUE,
  detection_source TEXT NOT NULL DEFAULT 'gps',
  accuracy_m REAL NOT NULL DEFAULT 0,
  dwell_ms INTEGER NOT NULL DEFAULT 0,
  crossed_at TEXT NOT NULL,
  UNIQUE(progress_id, checkpoint_id)
);

CREATE INDEX IF NOT EXISTS idx_checkpoint_passes_progress
  ON checkpoint_passes (progress_id, crossed_at ASC);

CREATE INDEX IF NOT EXISTS idx_checkpoint_passes_checkpoint
  ON checkpoint_passes (checkpoint_id, crossed_at DESC);
