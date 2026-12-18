-- Collaborative crowd-sourced AR spatial calibration profiles, recursive update history,
-- and admin-only calibration diagnostic sample images (stored in private R2).

CREATE TABLE IF NOT EXISTS parcel_spatial_calibrations (
  location_key TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL DEFAULT '',
  geohash TEXT NOT NULL DEFAULT '',
  location_label TEXT NOT NULL DEFAULT '',
  scene_kind TEXT NOT NULL DEFAULT 'unknown',
  indoor_likelihood REAL NOT NULL DEFAULT 0,
  initial_quality_score REAL NOT NULL DEFAULT 0,
  current_quality_score REAL NOT NULL DEFAULT 0,
  quality_delta REAL NOT NULL DEFAULT 0,
  recursive_updates_count INTEGER NOT NULL DEFAULT 0,
  total_contributions_count INTEGER NOT NULL DEFAULT 0,
  accepted_contributions_count INTEGER NOT NULL DEFAULT 0,
  rejected_contributions_count INTEGER NOT NULL DEFAULT 0,
  unique_contributors_count INTEGER NOT NULL DEFAULT 0,
  contributors_json TEXT NOT NULL DEFAULT '[]',
  consensus_corners_json TEXT NOT NULL DEFAULT '[]',
  corner_count INTEGER NOT NULL DEFAULT 0,
  floor_angle_deg REAL,
  floor_horizon_v REAL,
  floor_plane_confidence REAL NOT NULL DEFAULT 0,
  consensus_floor_offset_m REAL NOT NULL DEFAULT 0,
  vertical_edge_strength REAL NOT NULL DEFAULT 0,
  camera_roll_residual_deg REAL NOT NULL DEFAULT 0,
  true_north_keyframes_count INTEGER NOT NULL DEFAULT 0,
  lighting_slots_json TEXT NOT NULL DEFAULT '[]',
  avg_inliers REAL NOT NULL DEFAULT 0,
  avg_reproj_err_px REAL NOT NULL DEFAULT 0,
  avg_lock_ms REAL NOT NULL DEFAULT 0,
  avg_gps_accuracy_m REAL NOT NULL DEFAULT 0,
  webxr_sessions_count INTEGER NOT NULL DEFAULT 0,
  interference_events_count INTEGER NOT NULL DEFAULT 0,
  sample_image_count INTEGER NOT NULL DEFAULT 0,
  quality_history_json TEXT NOT NULL DEFAULT '[]',
  first_calibrated_at TEXT NOT NULL,
  last_updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_parcel_spatial_calibrations_parcel
  ON parcel_spatial_calibrations (parcel_id, last_updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_parcel_spatial_calibrations_updated
  ON parcel_spatial_calibrations (last_updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_parcel_spatial_calibrations_quality
  ON parcel_spatial_calibrations (current_quality_score DESC, unique_contributors_count DESC);

CREATE TABLE IF NOT EXISTS calibration_contributions (
  id TEXT PRIMARY KEY,
  location_key TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  geohash TEXT NOT NULL DEFAULT '',
  user_sub TEXT NOT NULL DEFAULT '',
  actor_label TEXT NOT NULL DEFAULT '',
  accepted INTEGER NOT NULL DEFAULT 0,
  promoted_keyframes INTEGER NOT NULL DEFAULT 0,
  reject_reason TEXT NOT NULL DEFAULT '',
  quality_before REAL NOT NULL DEFAULT 0,
  quality_after REAL NOT NULL DEFAULT 0,
  quality_gain REAL NOT NULL DEFAULT 0,
  tracking_source TEXT NOT NULL DEFAULT '',
  lighting_slot TEXT NOT NULL DEFAULT 'daylight',
  heading_frame TEXT NOT NULL DEFAULT '',
  feature_count INTEGER NOT NULL DEFAULT 0,
  corner_count INTEGER NOT NULL DEFAULT 0,
  floor_angle_deg REAL,
  floor_plane_confidence REAL NOT NULL DEFAULT 0,
  indoor_likelihood REAL NOT NULL DEFAULT 0,
  inlier_count INTEGER NOT NULL DEFAULT 0,
  reproj_err_px REAL,
  lock_ms INTEGER,
  gps_accuracy_m REAL,
  magnetic_interference INTEGER NOT NULL DEFAULT 0,
  webxr_active INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calibration_contributions_loc
  ON calibration_contributions (location_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calibration_contributions_parcel
  ON calibration_contributions (parcel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calibration_contributions_created
  ON calibration_contributions (created_at DESC);

CREATE TABLE IF NOT EXISTS calibration_diagnostic_samples (
  id TEXT PRIMARY KEY,
  location_key TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  geohash TEXT NOT NULL DEFAULT '',
  contribution_id TEXT NOT NULL DEFAULT '',
  user_sub TEXT NOT NULL DEFAULT '',
  actor_label TEXT NOT NULL DEFAULT '',
  sample_kind TEXT NOT NULL DEFAULT 'calibration_lock',
  r2_key TEXT NOT NULL DEFAULT '',
  mime_type TEXT NOT NULL DEFAULT 'image/jpeg',
  byte_length INTEGER NOT NULL DEFAULT 0,
  width INTEGER NOT NULL DEFAULT 0,
  height INTEGER NOT NULL DEFAULT 0,
  thumbnail_data_url TEXT NOT NULL DEFAULT '',
  lighting_slot TEXT NOT NULL DEFAULT 'daylight',
  mean_luminance REAL,
  tracking_source TEXT NOT NULL DEFAULT '',
  gps_accuracy_m REAL,
  yaw_deg REAL,
  pitch_deg REAL,
  reproj_err_px REAL,
  inlier_count INTEGER NOT NULL DEFAULT 0,
  quality_score REAL NOT NULL DEFAULT 0,
  structural_overlay_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calibration_samples_loc
  ON calibration_diagnostic_samples (location_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calibration_samples_parcel
  ON calibration_diagnostic_samples (parcel_id, created_at DESC);
