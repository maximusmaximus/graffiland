-- Client-side sensor & micro-funnel telemetry tables (privacy-safe: 6-char geohash, zero raw frames, 14-day raw retention).
CREATE TABLE IF NOT EXISTS client_telemetry_events (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  anon_id TEXT NOT NULL DEFAULT '',
  app_version TEXT NOT NULL DEFAULT '',
  event_name TEXT NOT NULL,
  device_class TEXT NOT NULL DEFAULT 'unknown',
  os_family TEXT NOT NULL DEFAULT 'unknown',
  browser_family TEXT NOT NULL DEFAULT 'unknown',
  routed_mode TEXT NOT NULL DEFAULT '',
  blocking_sensor TEXT NOT NULL DEFAULT '',
  from_state TEXT NOT NULL DEFAULT '',
  to_state TEXT NOT NULL DEFAULT '',
  parcel_id TEXT NOT NULL DEFAULT '',
  geohash_6 TEXT NOT NULL DEFAULT '',
  duration_ms REAL DEFAULT NULL,
  numeric_metric REAL DEFAULT NULL,
  props_json TEXT NOT NULL DEFAULT '{}',
  ts_ms INTEGER NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_client_telemetry_ts
  ON client_telemetry_events (ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_client_telemetry_event_ts
  ON client_telemetry_events (event_name, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_client_telemetry_session
  ON client_telemetry_events (session_id, ts_ms ASC);

CREATE TABLE IF NOT EXISTS telemetry_daily_rollups (
  day TEXT NOT NULL,
  device_class TEXT NOT NULL DEFAULT 'unknown',
  total_sessions INTEGER NOT NULL DEFAULT 0,
  calibration_started INTEGER NOT NULL DEFAULT 0,
  calibration_locked INTEGER NOT NULL DEFAULT 0,
  calibration_abandoned INTEGER NOT NULL DEFAULT 0,
  first_stroke_sessions INTEGER NOT NULL DEFAULT 0,
  mint_confirmed_sessions INTEGER NOT NULL DEFAULT 0,
  help_friction_taps INTEGER NOT NULL DEFAULT 0,
  drift_events INTEGER NOT NULL DEFAULT 0,
  auto_recovered_drifts INTEGER NOT NULL DEFAULT 0,
  reloc_attempts INTEGER NOT NULL DEFAULT 0,
  reloc_successes INTEGER NOT NULL DEFAULT 0,
  desktop_fallback_sessions INTEGER NOT NULL DEFAULT 0,
  avg_lock_ms REAL DEFAULT NULL,
  avg_fps_p95 REAL DEFAULT NULL,
  top_blockers_json TEXT NOT NULL DEFAULT '[]',
  top_help_tips_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (day, device_class)
);
