-- 0018_transport_consensus_activities.sql
-- SPRAY.LAND Framework PR3: Transport (viewport & entity movement with size/cavity validation,
-- multi-party consent, feature persistence & replay nonce), Physical Object Consensus Keys
-- (D1 multi-camera sessions & PII-minimized attestations), and Declarative Activity Builder.
-- Strictly additive migration for zero-downtime D1 deploys.

CREATE TABLE IF NOT EXISTS transport_requests (
  id TEXT PRIMARY KEY,
  transport_kind TEXT NOT NULL DEFAULT 'entity',
  source_parcel_id TEXT NOT NULL,
  target_parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL DEFAULT '',
  link_id TEXT NOT NULL DEFAULT '',
  requested_by_sub TEXT NOT NULL,
  requested_by_role TEXT NOT NULL DEFAULT 'other_human',
  requested_by_address TEXT NOT NULL DEFAULT '',
  feature_persistence_policy TEXT NOT NULL DEFAULT 'keep_all',
  resolved_persistence_policy TEXT NOT NULL DEFAULT '',
  target_anchor_json TEXT NOT NULL DEFAULT '{}',
  size_validation_json TEXT NOT NULL DEFAULT '{}',
  source_consent_status TEXT NOT NULL DEFAULT 'pending',
  source_proposal_id TEXT NOT NULL DEFAULT '',
  target_consent_status TEXT NOT NULL DEFAULT 'pending',
  target_proposal_id TEXT NOT NULL DEFAULT '',
  replay_nonce TEXT NOT NULL UNIQUE,
  nonce_consumed_at TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  execution_result_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  executed_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transport_requests_source_status
  ON transport_requests (source_parcel_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transport_requests_target_status
  ON transport_requests (target_parcel_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_transport_requests_sculpture
  ON transport_requests (sculpture_id, status);

CREATE TABLE IF NOT EXISTS physical_key_objects (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  object_category TEXT NOT NULL DEFAULT 'custom',
  reference_dhash TEXT NOT NULL DEFAULT '',
  reference_orb_hash TEXT NOT NULL DEFAULT '',
  reference_palette_json TEXT NOT NULL DEFAULT '[]',
  required_cameras INTEGER NOT NULL DEFAULT 2,
  session_window_sec INTEGER NOT NULL DEFAULT 120,
  max_distance_m REAL NOT NULL DEFAULT 35.0,
  outcome_type TEXT NOT NULL DEFAULT 'trigger',
  outcome_payload_json TEXT NOT NULL DEFAULT '{}',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by_sub TEXT NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'landholder',
  consensus_count INTEGER NOT NULL DEFAULT 0,
  last_consensus_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_physical_key_objects_parcel
  ON physical_key_objects (parcel_id, enabled, created_at DESC);

CREATE TABLE IF NOT EXISTS consensus_sessions (
  id TEXT PRIMARY KEY,
  key_object_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  initiated_by_sub TEXT NOT NULL,
  required_cameras INTEGER NOT NULL DEFAULT 2,
  attestation_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  outcome_executed INTEGER NOT NULL DEFAULT 0,
  outcome_result_json TEXT NOT NULL DEFAULT '{}',
  consensus_proof_hash TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL,
  reached_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_consensus_sessions_key_status
  ON consensus_sessions (key_object_id, status, expires_at DESC);

CREATE INDEX IF NOT EXISTS idx_consensus_sessions_parcel
  ON consensus_sessions (parcel_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS consensus_attestations (
  id TEXT PRIMARY KEY,
  session_id TEXT NOT NULL,
  key_object_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  observer_sub_hash TEXT NOT NULL,
  observer_sub TEXT NOT NULL,
  camera_fingerprint_hash TEXT NOT NULL,
  visual_dhash TEXT NOT NULL,
  orb_descriptor_hash TEXT NOT NULL DEFAULT '',
  view_angle_deg REAL NOT NULL DEFAULT 0,
  gps_distance_m REAL NOT NULL DEFAULT 0,
  pol_score INTEGER NOT NULL DEFAULT 0,
  similarity_score REAL NOT NULL DEFAULT 0,
  attestation_nonce TEXT NOT NULL UNIQUE,
  created_at TEXT NOT NULL,
  UNIQUE(session_id, observer_sub_hash),
  UNIQUE(session_id, camera_fingerprint_hash)
);

CREATE INDEX IF NOT EXISTS idx_consensus_attestations_session
  ON consensus_attestations (session_id, created_at ASC);

CREATE TABLE IF NOT EXISTS land_activities (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  slug TEXT NOT NULL DEFAULT '',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'discovery',
  difficulty TEXT NOT NULL DEFAULT 'simple',
  template_id TEXT NOT NULL DEFAULT '',
  schema_version TEXT NOT NULL DEFAULT 'spray-activity-v1',
  definition_json TEXT NOT NULL,
  definition_hash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  play_count INTEGER NOT NULL DEFAULT 0,
  completion_count INTEGER NOT NULL DEFAULT 0,
  created_by_sub TEXT NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'landholder',
  proposal_id TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_activities_parcel_status
  ON land_activities (parcel_id, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_land_activities_category_status
  ON land_activities (category, status, created_at DESC);
