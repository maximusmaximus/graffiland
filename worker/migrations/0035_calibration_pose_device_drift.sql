-- Calibration v2: post-lock tracking drift reports table (idempotent).
-- Additive columns on parcel_spatial_calibrations, calibration_contributions, and
-- calibration_diagnostic_samples are applied idempotently via run_d1_alter_cmd in cd-canary.yml
-- and in worker/schema.sql / server/db.mjs for fresh DBs.

CREATE TABLE IF NOT EXISTS calibration_drift_reports (
  id TEXT PRIMARY KEY,
  location_key TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  geohash TEXT NOT NULL DEFAULT '',
  user_sub TEXT NOT NULL DEFAULT '',
  actor_label TEXT NOT NULL DEFAULT '',
  tracking_source TEXT NOT NULL DEFAULT '',
  webxr_active INTEGER NOT NULL DEFAULT 0,
  elapsed_sec REAL NOT NULL DEFAULT 0,
  yaw_drift_deg_per_min REAL NOT NULL DEFAULT 0,
  max_yaw_step_deg REAL NOT NULL DEFAULT 0,
  orb_correction_deg REAL NOT NULL DEFAULT 0,
  relocalization_count INTEGER NOT NULL DEFAULT 0,
  tracking_loss_count INTEGER NOT NULL DEFAULT 0,
  interference_count INTEGER NOT NULL DEFAULT 0,
  avg_reproj_err_px REAL,
  camera_pitch_deg REAL,
  camera_roll_deg REAL,
  device_os TEXT NOT NULL DEFAULT '',
  device_browser TEXT NOT NULL DEFAULT '',
  device_summary TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_calibration_drift_loc
  ON calibration_drift_reports (location_key, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_calibration_drift_created
  ON calibration_drift_reports (created_at DESC);
