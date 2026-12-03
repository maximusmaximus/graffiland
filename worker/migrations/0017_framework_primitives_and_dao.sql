-- 0017_framework_primitives_and_dao.sql
-- SPRAY.LAND Framework PR1: Core data models for Triggers, Links, Typed Proposal Queues,
-- Land DAO Governance, On-Chain Treasury Ledger Mirror, and Public-Edit Permissions.
-- Strictly additive migration for zero-downtime D1 deploys.

CREATE TABLE IF NOT EXISTS land_triggers (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL DEFAULT 'land',
  trigger_type TEXT NOT NULL,
  name TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  is_hidden INTEGER NOT NULL DEFAULT 0,
  unlock_mode TEXT NOT NULL DEFAULT 'none',
  unlock_secret_hash TEXT NOT NULL DEFAULT '',
  unlock_hint TEXT NOT NULL DEFAULT '',
  chat_command TEXT NOT NULL DEFAULT '',
  proximity_radius_m REAL NOT NULL DEFAULT 4.0,
  action_type TEXT NOT NULL DEFAULT 'notify',
  action_payload_json TEXT NOT NULL DEFAULT '{}',
  physics_meta_json TEXT NOT NULL DEFAULT '{}',
  cooldown_sec INTEGER NOT NULL DEFAULT 0,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by_sub TEXT NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'landholder',
  creator_signature TEXT NOT NULL DEFAULT '',
  creator_signer_address TEXT NOT NULL DEFAULT '',
  fire_count INTEGER NOT NULL DEFAULT 0,
  last_fired_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_triggers_parcel_enabled
  ON land_triggers (parcel_id, enabled, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_land_triggers_sculpture
  ON land_triggers (sculpture_id, enabled);

CREATE INDEX IF NOT EXISTS idx_land_triggers_chat_cmd
  ON land_triggers (parcel_id, trigger_type, chat_command);

CREATE TABLE IF NOT EXISTS trigger_audit_log (
  id TEXT PRIMARY KEY,
  trigger_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_sub TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  actor_address TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_trigger_audit_trigger
  ON trigger_audit_log (trigger_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_trigger_audit_parcel
  ON trigger_audit_log (parcel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS entity_links (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL DEFAULT '',
  entity_type TEXT NOT NULL DEFAULT 'land',
  link_type TEXT NOT NULL DEFAULT 'web',
  direction TEXT NOT NULL DEFAULT 'bidirectional',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  target_url TEXT NOT NULL DEFAULT '',
  target_parcel_id TEXT NOT NULL DEFAULT '',
  target_sculpture_id TEXT NOT NULL DEFAULT '',
  surface_attachment_json TEXT NOT NULL DEFAULT '{}',
  is_hidden INTEGER NOT NULL DEFAULT 0,
  unlock_trigger_id TEXT NOT NULL DEFAULT '',
  media_mime_type TEXT NOT NULL DEFAULT '',
  media_byte_length INTEGER NOT NULL DEFAULT 0,
  preview_url TEXT NOT NULL DEFAULT '',
  preview_r2_key TEXT NOT NULL DEFAULT '',
  preview_width INTEGER NOT NULL DEFAULT 0,
  preview_height INTEGER NOT NULL DEFAULT 0,
  preview_status TEXT NOT NULL DEFAULT 'none',
  full_res_policy TEXT NOT NULL DEFAULT 'creator_url',
  full_res_url TEXT NOT NULL DEFAULT '',
  enabled INTEGER NOT NULL DEFAULT 1,
  created_by_sub TEXT NOT NULL,
  created_by_role TEXT NOT NULL DEFAULT 'landholder',
  creator_signature TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_entity_links_parcel_enabled
  ON entity_links (parcel_id, enabled, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_entity_links_sculpture
  ON entity_links (sculpture_id, enabled);

CREATE TABLE IF NOT EXISTS proposal_queues (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL DEFAULT '',
  queue_type TEXT NOT NULL,
  action TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  proposer_sub TEXT NOT NULL,
  proposer_role TEXT NOT NULL DEFAULT 'other_human',
  proposer_name TEXT NOT NULL DEFAULT '',
  proposer_address TEXT NOT NULL DEFAULT '',
  proposer_signature TEXT NOT NULL DEFAULT '',
  pairing_code TEXT NOT NULL DEFAULT '',
  governance_mode TEXT NOT NULL DEFAULT 'landholder',
  required_approvals INTEGER NOT NULL DEFAULT 1,
  accept_count INTEGER NOT NULL DEFAULT 0,
  reject_count INTEGER NOT NULL DEFAULT 0,
  requires_presence INTEGER NOT NULL DEFAULT 0,
  requires_pol INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'pending',
  decision_by_sub TEXT NOT NULL DEFAULT '',
  decision_signer_address TEXT NOT NULL DEFAULT '',
  decision_signature TEXT NOT NULL DEFAULT '',
  decision_note TEXT NOT NULL DEFAULT '',
  execution_result_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  resolved_at TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proposal_queues_parcel_queue_status
  ON proposal_queues (parcel_id, queue_type, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proposal_queues_proposer_status
  ON proposal_queues (proposer_sub, status, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_proposal_queues_status_expires
  ON proposal_queues (status, expires_at);

CREATE TABLE IF NOT EXISTS proposal_audit_log (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  event_type TEXT NOT NULL,
  actor_sub TEXT NOT NULL DEFAULT '',
  actor_role TEXT NOT NULL DEFAULT '',
  actor_address TEXT NOT NULL DEFAULT '',
  signature TEXT NOT NULL DEFAULT '',
  detail_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_proposal_audit_proposal
  ON proposal_audit_log (proposal_id, created_at DESC);

CREATE TABLE IF NOT EXISTS land_daos (
  parcel_id TEXT PRIMARY KEY,
  status TEXT NOT NULL DEFAULT 'active',
  preset TEXT NOT NULL,
  quorum_threshold INTEGER NOT NULL,
  member_cap INTEGER NOT NULL,
  activated_by_sub TEXT NOT NULL,
  original_landholder_sub TEXT NOT NULL,
  original_landholder_delegated INTEGER NOT NULL DEFAULT 1,
  require_presence_chat INTEGER NOT NULL DEFAULT 0,
  require_presence_proposals INTEGER NOT NULL DEFAULT 0,
  require_presence_major_decisions INTEGER NOT NULL DEFAULT 0,
  require_pol_major_decisions INTEGER NOT NULL DEFAULT 0,
  treasury_contract_address TEXT NOT NULL DEFAULT '',
  treasury_chain_id INTEGER NOT NULL DEFAULT 46630,
  treasury_spend_nonce INTEGER NOT NULL DEFAULT 0,
  activated_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS land_dao_members (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  wallet_address TEXT NOT NULL DEFAULT '',
  display_name TEXT NOT NULL DEFAULT '',
  seat_index INTEGER NOT NULL,
  source TEXT NOT NULL DEFAULT 'chat_member',
  status TEXT NOT NULL DEFAULT 'active',
  joined_at TEXT NOT NULL,
  UNIQUE(parcel_id, user_sub)
);

CREATE INDEX IF NOT EXISTS idx_land_dao_members_user
  ON land_dao_members (user_sub, status);

CREATE INDEX IF NOT EXISTS idx_land_dao_members_parcel_seat
  ON land_dao_members (parcel_id, status, seat_index ASC);

CREATE TABLE IF NOT EXISTS land_dao_votes (
  id TEXT PRIMARY KEY,
  proposal_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  voter_sub TEXT NOT NULL,
  voter_address TEXT NOT NULL DEFAULT '',
  decision TEXT NOT NULL,
  signature TEXT NOT NULL DEFAULT '',
  treasury_eip712_signature TEXT NOT NULL DEFAULT '',
  presence_verified INTEGER NOT NULL DEFAULT 0,
  pol_verified INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE(proposal_id, voter_sub)
);

CREATE INDEX IF NOT EXISTS idx_land_dao_votes_proposal
  ON land_dao_votes (proposal_id, decision);

CREATE INDEX IF NOT EXISTS idx_land_dao_votes_parcel_voter
  ON land_dao_votes (parcel_id, voter_sub);

CREATE TABLE IF NOT EXISTS land_dao_treasury_ledger (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  entry_type TEXT NOT NULL,
  token_symbol TEXT NOT NULL DEFAULT 'ETH',
  token_address TEXT NOT NULL DEFAULT '0x0000000000000000000000000000000000000000',
  amount_wei TEXT NOT NULL,
  amount_display TEXT NOT NULL DEFAULT '0',
  from_address TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL DEFAULT '',
  proposal_id TEXT NOT NULL DEFAULT '',
  vault_address TEXT NOT NULL DEFAULT '',
  chain_id INTEGER NOT NULL DEFAULT 46630,
  tx_hash TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'confirmed',
  created_by_sub TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_dao_treasury_parcel_time
  ON land_dao_treasury_ledger (parcel_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_land_dao_treasury_proposal
  ON land_dao_treasury_ledger (proposal_id);

-- Additive columns on existing tables (applied after idempotent table creation)
ALTER TABLE land_settings ADD COLUMN public_edit_mode TEXT NOT NULL DEFAULT 'proposal_required';
ALTER TABLE land_settings ADD COLUMN allow_public_triggers INTEGER NOT NULL DEFAULT 1;
ALTER TABLE land_settings ADD COLUMN allow_public_links INTEGER NOT NULL DEFAULT 1;
ALTER TABLE user_notification_prefs ADD COLUMN governance_proposals INTEGER NOT NULL DEFAULT 1;
