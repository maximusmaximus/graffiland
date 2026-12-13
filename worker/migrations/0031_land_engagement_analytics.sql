-- 0031: Agentic Land, Object & Activity Engagement Analytics tables.
-- Stores privacy-safe (hashed visitor/actor keys, zero PII) dwell-time visit sessions,
-- per-land engagement rollups, and per-entity (sculpture/activity/trigger/link/quest/key_object)
-- interaction & funnel rollups for sophisticated agentic discovery and placement intelligence.

CREATE TABLE IF NOT EXISTS land_visit_sessions (
  session_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  visitor_key_hash TEXT NOT NULL,
  visit_mode TEXT NOT NULL DEFAULT 'web_3d',
  entry_source TEXT NOT NULL DEFAULT 'direct',
  pol_verified INTEGER NOT NULL DEFAULT 0,
  active_dwell_ms INTEGER NOT NULL DEFAULT 0,
  interaction_count INTEGER NOT NULL DEFAULT 0,
  started_at_ms INTEGER NOT NULL,
  last_heartbeat_at_ms INTEGER NOT NULL,
  PRIMARY KEY (session_id, parcel_id)
);

CREATE INDEX IF NOT EXISTS idx_land_visit_sessions_parcel_time
  ON land_visit_sessions (parcel_id, last_heartbeat_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_land_visit_sessions_parcel_visitor
  ON land_visit_sessions (parcel_id, visitor_key_hash);

CREATE INDEX IF NOT EXISTS idx_land_visit_sessions_started
  ON land_visit_sessions (started_at_ms DESC);

CREATE TABLE IF NOT EXISTS land_engagement_stats (
  parcel_id TEXT PRIMARY KEY,
  total_visits_all INTEGER NOT NULL DEFAULT 0,
  irl_visits_all INTEGER NOT NULL DEFAULT 0,
  web_visits_all INTEGER NOT NULL DEFAULT 0,
  total_dwell_sec REAL NOT NULL DEFAULT 0,
  irl_dwell_sec REAL NOT NULL DEFAULT 0,
  web_dwell_sec REAL NOT NULL DEFAULT 0,
  bounced_visits INTEGER NOT NULL DEFAULT 0,
  engaged_visits INTEGER NOT NULL DEFAULT 0,
  dwell_buckets_json TEXT NOT NULL DEFAULT '{}',
  hourly_visits_json TEXT NOT NULL DEFAULT '{}',
  entry_sources_json TEXT NOT NULL DEFAULT '{}',
  last_visit_at_ms INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_engagement_stats_dwell
  ON land_engagement_stats (total_dwell_sec DESC);

CREATE INDEX IF NOT EXISTS idx_land_engagement_stats_visits
  ON land_engagement_stats (total_visits_all DESC);

CREATE TABLE IF NOT EXISTS entity_engagement_stats (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  views_all INTEGER NOT NULL DEFAULT 0,
  interactions_all INTEGER NOT NULL DEFAULT 0,
  completions_all INTEGER NOT NULL DEFAULT 0,
  clicks_all INTEGER NOT NULL DEFAULT 0,
  snapshots_all INTEGER NOT NULL DEFAULT 0,
  total_dwell_sec REAL NOT NULL DEFAULT 0,
  total_completion_sec REAL NOT NULL DEFAULT 0,
  total_load_ms REAL NOT NULL DEFAULT 0,
  load_samples INTEGER NOT NULL DEFAULT 0,
  drop_off_json TEXT NOT NULL DEFAULT '{}',
  meta_json TEXT NOT NULL DEFAULT '{}',
  last_active_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (entity_type, entity_id)
);

CREATE INDEX IF NOT EXISTS idx_entity_engagement_parcel_type
  ON entity_engagement_stats (parcel_id, entity_type, views_all DESC);

CREATE INDEX IF NOT EXISTS idx_entity_engagement_type_views
  ON entity_engagement_stats (entity_type, views_all DESC);

CREATE TABLE IF NOT EXISTS entity_engagement_actors (
  entity_type TEXT NOT NULL,
  entity_id TEXT NOT NULL,
  actor_key_hash TEXT NOT NULL,
  last_seen_at_ms INTEGER NOT NULL,
  PRIMARY KEY (entity_type, entity_id, actor_key_hash)
);

CREATE INDEX IF NOT EXISTS idx_entity_engagement_actors_entity
  ON entity_engagement_actors (entity_type, entity_id, last_seen_at_ms DESC);
