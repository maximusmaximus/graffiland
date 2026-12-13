CREATE TABLE IF NOT EXISTS users (
  id TEXT PRIMARY KEY,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  bio TEXT NOT NULL DEFAULT '',
  username_updated_at TEXT NOT NULL DEFAULT '',
  picture TEXT DEFAULT '',
  avatar_image TEXT NOT NULL DEFAULT '',
  header_image TEXT NOT NULL DEFAULT '',
  profile_public INTEGER NOT NULL DEFAULT 1,
  show_agent_names INTEGER NOT NULL DEFAULT 0,
  user_number INTEGER NOT NULL DEFAULT 0,
  wallet_address TEXT NOT NULL,
  encrypted_wallet_json TEXT NOT NULL,
  custom_payout_address TEXT DEFAULT '',
  is_admin INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  last_login_at TEXT NOT NULL
);

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_username_lower
  ON users (LOWER(username))
  WHERE username != '';

CREATE UNIQUE INDEX IF NOT EXISTS idx_users_user_number
  ON users (user_number)
  WHERE user_number > 0;

CREATE TABLE IF NOT EXISTS sculptures (
  id TEXT PRIMARY KEY,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  creator_sub TEXT NOT NULL,
  creator_name TEXT NOT NULL,
  creator_email TEXT NOT NULL,
  recipient_address TEXT NOT NULL,
  lat REAL NOT NULL,
  lng REAL NOT NULL,
  altitude REAL,
  accuracy REAL,
  heading REAL,
  parcel_id TEXT NOT NULL,
  geohash TEXT NOT NULL,
  place_name TEXT DEFAULT '',
  country TEXT DEFAULT '',
  timezone TEXT DEFAULT '',
  voxels_json TEXT NOT NULL,
  voxel_count INTEGER NOT NULL,
  pol_score INTEGER NOT NULL,
  pol_json TEXT NOT NULL,
  proof_hash TEXT NOT NULL,
  preview_data_url TEXT DEFAULT '',
  og_preview_url TEXT DEFAULT '',
  ipfs_metadata_cid TEXT NOT NULL,
  ipfs_model_cid TEXT NOT NULL,
  ipfs_image_cid TEXT NOT NULL,
  ipfs_gateway_url TEXT NOT NULL,
  chain_id INTEGER NOT NULL,
  chain_name TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  token_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  simulated_chain INTEGER NOT NULL DEFAULT 0,
  royalty_bps INTEGER NOT NULL DEFAULT 500,
  royalty_receiver TEXT NOT NULL,
  hidden INTEGER NOT NULL DEFAULT 0,
  hidden_reason TEXT DEFAULT '',
  hidden_by TEXT DEFAULT '',
  terms_accepted_version TEXT NOT NULL,
  created_at TEXT NOT NULL,
  FOREIGN KEY (creator_sub) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_sculptures_parcel ON sculptures(parcel_id);
CREATE INDEX IF NOT EXISTS idx_sculptures_hidden ON sculptures(hidden);
CREATE INDEX IF NOT EXISTS idx_sculptures_lat_lng ON sculptures(lat, lng);

CREATE TABLE IF NOT EXISTS land_parcels (
  parcel_id TEXT PRIMARY KEY,
  geohash TEXT NOT NULL,
  center_lat REAL NOT NULL,
  center_lng REAL NOT NULL,
  first_claimant_sub TEXT NOT NULL,
  first_claimant_address TEXT NOT NULL,
  latest_claimant_address TEXT NOT NULL,
  sculpture_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sculpture_chat_boards (
  sculpture_id TEXT PRIMARY KEY,
  creator_sub TEXT NOT NULL,
  key_epoch INTEGER NOT NULL DEFAULT 1,
  room_key_commit TEXT NOT NULL,
  clue_prompt TEXT DEFAULT '',
  clue_wrapped_json TEXT DEFAULT '',
  auto_grant_pol INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sculpture_chat_grants (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  key_epoch INTEGER NOT NULL DEFAULT 1,
  requester_sub TEXT NOT NULL,
  requester_name TEXT NOT NULL,
  requester_ecdh_pub_jwk TEXT NOT NULL,
  requester_sign_pub_jwk TEXT NOT NULL,
  requester_pub_fp TEXT NOT NULL,
  sight_proof_json TEXT NOT NULL,
  sight_score INTEGER NOT NULL,
  sight_distance_m REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  grantor_sub TEXT DEFAULT '',
  grantor_ecdh_pub_jwk TEXT DEFAULT '',
  grantor_sign_pub_jwk TEXT DEFAULT '',
  wrapped_key_json TEXT DEFAULT '',
  grant_sig TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(sculpture_id, key_epoch, requester_pub_fp)
);

CREATE INDEX IF NOT EXISTS idx_chat_grants_sculpture_status ON sculpture_chat_grants(sculpture_id, key_epoch, status);
CREATE INDEX IF NOT EXISTS idx_chat_grants_requester ON sculpture_chat_grants(requester_sub, status);

CREATE TABLE IF NOT EXISTS sculpture_chat_messages (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  key_epoch INTEGER NOT NULL DEFAULT 1,
  sender_sub TEXT NOT NULL,
  sender_pub_fp TEXT NOT NULL,
  sender_sign_pub_jwk TEXT NOT NULL,
  iv_b64 TEXT NOT NULL,
  ciphertext_b64 TEXT NOT NULL,
  aad_json TEXT NOT NULL,
  signature_b64 TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chat_msgs_sculpture_time ON sculpture_chat_messages(sculpture_id, key_epoch, created_at);

CREATE TABLE IF NOT EXISTS user_chat_key_backups (
  user_id TEXT PRIMARY KEY,
  version INTEGER NOT NULL DEFAULT 1,
  wrap_method TEXT NOT NULL DEFAULT 'pin-pbkdf2',
  salt_b64 TEXT NOT NULL,
  iterations INTEGER NOT NULL DEFAULT 210000,
  prf_credential_id TEXT DEFAULT '',
  iv_b64 TEXT NOT NULL,
  ciphertext_b64 TEXT NOT NULL,
  aad_json TEXT NOT NULL,
  pub_fingerprint TEXT DEFAULT '',
  key_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sculpture_transfers (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  token_id TEXT NOT NULL,
  tx_hash TEXT NOT NULL,
  simulated INTEGER NOT NULL DEFAULT 0,
  method TEXT NOT NULL,
  transferred_by_sub TEXT DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_transfers_sculpture_time ON sculpture_transfers(sculpture_id, created_at);

CREATE TABLE IF NOT EXISTS agent_sessions (
  code TEXT PRIMARY KEY,
  creator_sub TEXT DEFAULT '',
  location_json TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  geohash TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',
  agent_name TEXT DEFAULT '',
  draft_title TEXT DEFAULT '',
  draft_description TEXT DEFAULT '',
  draft_voxels_json TEXT DEFAULT '[]',
  voxel_count INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_agent_sessions_expires ON agent_sessions(expires_at);

CREATE TABLE IF NOT EXISTS sculpture_drafts (
  id TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  title TEXT DEFAULT '',
  description TEXT DEFAULT '',
  lat REAL,
  lng REAL,
  altitude REAL,
  parcel_id TEXT DEFAULT '',
  geohash TEXT DEFAULT '',
  voxels_json TEXT NOT NULL,
  voxel_count INTEGER NOT NULL DEFAULT 0,
  surface_anchor_json TEXT DEFAULT '',
  preview_data_url TEXT DEFAULT '',
  source TEXT DEFAULT 'manual',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_drafts_owner_updated ON sculpture_drafts(owner_sub, updated_at DESC);

CREATE TABLE IF NOT EXISTS mcp_pairings (
  code TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'pending',
  agent_name TEXT DEFAULT '',
  agent_address TEXT DEFAULT '',
  key_connected INTEGER NOT NULL DEFAULT 0,
  challenge_nonce TEXT NOT NULL,
  connected_at TEXT DEFAULT '',
  last_active_at TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mcp_pairings_owner_status ON mcp_pairings(owner_sub, status, created_at DESC);

CREATE TABLE IF NOT EXISTS land_signature_requests (
  id TEXT PRIMARY KEY,
  pairing_code TEXT DEFAULT '',
  owner_sub TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  action TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT DEFAULT '',
  payload_json TEXT NOT NULL,
  payload_hash TEXT NOT NULL,
  canonical_message TEXT NOT NULL,
  nonce TEXT NOT NULL,
  requested_by TEXT NOT NULL DEFAULT 'agent',
  agent_name TEXT DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',
  signed_by TEXT DEFAULT '',
  signer_address TEXT DEFAULT '',
  signature TEXT DEFAULT '',
  tx_hash TEXT DEFAULT '',
  result_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sigreq_owner_status ON land_signature_requests(owner_sub, status, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sigreq_owner_updated ON land_signature_requests(owner_sub, updated_at DESC, created_at DESC);
CREATE INDEX IF NOT EXISTS idx_sigreq_owner_addr_lower ON land_signature_requests(LOWER(owner_address), status, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_sigreq_status_expires ON land_signature_requests(status, expires_at);

CREATE TABLE IF NOT EXISTS parcel_curations (
  parcel_id TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  custom_name TEXT DEFAULT '',
  curation_note TEXT DEFAULT '',
  featured_sculpture_id TEXT DEFAULT '',
  allow_public_ar INTEGER NOT NULL DEFAULT 1,
  last_signed_tx_hash TEXT DEFAULT '',
  previous_slugs_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sculpture_pin_batches (
  sculpture_id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  geohash TEXT NOT NULL,
  batch_seq INTEGER NOT NULL DEFAULT 0,
  pin_count INTEGER NOT NULL DEFAULT 0,
  seal_secret_b64 TEXT NOT NULL,
  key_commitment TEXT NOT NULL,
  ipfs_cid TEXT DEFAULT '',
  ipfs_uri TEXT DEFAULT '',
  ipfs_gateway_url TEXT DEFAULT '',
  encrypted_batch_json TEXT NOT NULL DEFAULT '{}',
  updated_by_sub TEXT DEFAULT '',
  updated_by_address TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_pin_batches_parcel
  ON sculpture_pin_batches (parcel_id, updated_at);

CREATE TABLE IF NOT EXISTS parcel_presence_challenges (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  geohash TEXT NOT NULL,
  user_id TEXT NOT NULL,
  nonce TEXT NOT NULL,
  consumed INTEGER NOT NULL DEFAULT 0,
  requester_pub_fp TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  consumed_at TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_parcel_challenges_user
  ON parcel_presence_challenges (sculpture_id, user_id, consumed);

CREATE TABLE IF NOT EXISTS sculpture_models (
  sculpture_id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  model_format TEXT NOT NULL,
  mime_type TEXT NOT NULL,
  source_type TEXT NOT NULL DEFAULT 'ipfs',
  model_url TEXT DEFAULT '',
  model_cid TEXT DEFAULT '',
  model_uri TEXT DEFAULT '',
  gateway_url TEXT DEFAULT '',
  inline_b64 TEXT DEFAULT '',
  byte_length INTEGER NOT NULL DEFAULT 0,
  scale REAL NOT NULL DEFAULT 1,
  rotation_y REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sculpture_models_parcel
  ON sculpture_models (parcel_id);

CREATE TABLE IF NOT EXISTS land_settings (
  parcel_id TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  owner_address TEXT NOT NULL,
  allow_agent_erase INTEGER NOT NULL DEFAULT 1,
  allow_contributor_edits INTEGER NOT NULL DEFAULT 1,
  freeze_placements INTEGER NOT NULL DEFAULT 0,
  require_approval INTEGER NOT NULL DEFAULT 0,
  chat_access_mode TEXT NOT NULL DEFAULT 'open',
  chat_allow_agents INTEGER NOT NULL DEFAULT 1,
  chat_name TEXT NOT NULL DEFAULT '',
  og_image_mode TEXT NOT NULL DEFAULT 'auto',
  og_custom_image_url TEXT NOT NULL DEFAULT '',
  og_preview_image_url TEXT NOT NULL DEFAULT '',
  og_preview_sig TEXT NOT NULL DEFAULT '',
  og_preview_updated_at TEXT NOT NULL DEFAULT '',
  public_edit_mode TEXT NOT NULL DEFAULT 'proposal_required',
  allow_public_triggers INTEGER NOT NULL DEFAULT 1,
  allow_public_links INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS land_chat_whitelist (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  user_sub TEXT NOT NULL,
  username TEXT DEFAULT '',
  email TEXT DEFAULT '',
  wallet_address TEXT DEFAULT '',
  added_by_sub TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(parcel_id, user_sub)
);

CREATE INDEX IF NOT EXISTS idx_land_chat_whitelist_parcel
  ON land_chat_whitelist (parcel_id, user_sub);

CREATE TABLE IF NOT EXISTS land_contributors (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  contributor_sub TEXT NOT NULL,
  contributor_email TEXT DEFAULT '',
  contributor_name TEXT DEFAULT '',
  contributor_address TEXT DEFAULT '',
  can_edit_sculptures INTEGER NOT NULL DEFAULT 1,
  added_by_sub TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  UNIQUE(parcel_id, contributor_sub)
);

CREATE INDEX IF NOT EXISTS idx_land_contributors_parcel
  ON land_contributors (parcel_id, contributor_sub);

CREATE TABLE IF NOT EXISTS relayer_usage (
  user_id TEXT NOT NULL,
  day_key TEXT NOT NULL,
  op_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_id, day_key)
);

CREATE TABLE IF NOT EXISTS parcel_landmark_anchors (
  parcel_id TEXT PRIMARY KEY,
  geohash TEXT NOT NULL,
  anchor_cid TEXT DEFAULT '',
  anchor_uri TEXT DEFAULT '',
  descriptor_digest TEXT NOT NULL,
  keyframe_count INTEGER NOT NULL DEFAULT 0,
  feature_count INTEGER NOT NULL DEFAULT 0,
  anchor_pack_json TEXT NOT NULL,
  creator_sub TEXT NOT NULL,
  updated_by_sub TEXT NOT NULL,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS sculpture_anchors (
  sculpture_id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  dx REAL NOT NULL DEFAULT 0,
  dy REAL NOT NULL DEFAULT 0,
  dz REAL NOT NULL DEFAULT 0,
  yaw REAL NOT NULL DEFAULT 0,
  current_rev INTEGER NOT NULL DEFAULT 1,
  last_erc4906_tx_hash TEXT DEFAULT '',
  mesh_stats_json TEXT DEFAULT '{}',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sculpture_anchors_parcel
  ON sculpture_anchors (parcel_id);

CREATE TABLE IF NOT EXISTS sculpture_revisions (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  rev_num INTEGER NOT NULL,
  editor_sub TEXT NOT NULL,
  editor_name TEXT DEFAULT '',
  editor_role TEXT NOT NULL DEFAULT 'owner',
  model_type TEXT NOT NULL DEFAULT 'voxel',
  voxels_json TEXT NOT NULL DEFAULT '[]',
  voxel_count INTEGER NOT NULL DEFAULT 0,
  title TEXT NOT NULL,
  description TEXT NOT NULL,
  ipfs_metadata_cid TEXT NOT NULL,
  ipfs_model_cid TEXT NOT NULL,
  ipfs_image_cid TEXT NOT NULL,
  change_summary TEXT DEFAULT '',
  custom_model_json TEXT DEFAULT '',
  anchor_offset_json TEXT DEFAULT '{}',
  created_at TEXT NOT NULL,
  UNIQUE(sculpture_id, rev_num)
);

CREATE INDEX IF NOT EXISTS idx_sculpture_revisions_lookup
  ON sculpture_revisions (sculpture_id, rev_num DESC);

CREATE TABLE IF NOT EXISTS user_passkeys (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL UNIQUE,
  public_key_spki_b64 TEXT NOT NULL,
  alg INTEGER NOT NULL DEFAULT -7,
  sign_count INTEGER NOT NULL DEFAULT 0,
  rp_id TEXT DEFAULT '',
  device_label TEXT DEFAULT '',
  created_at TEXT NOT NULL,
  last_used_at TEXT DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_user_passkeys_user
  ON user_passkeys (user_id);

CREATE TABLE IF NOT EXISTS land_security_policies (
  parcel_id TEXT PRIMARY KEY,
  owner_sub TEXT NOT NULL,
  require_passkey_unlock INTEGER NOT NULL DEFAULT 0,
  require_orb_unlock INTEGER NOT NULL DEFAULT 0,
  min_orb_inliers INTEGER NOT NULL DEFAULT 6,
  max_reproj_err_px REAL NOT NULL DEFAULT 8.0,
  origin_source TEXT NOT NULL DEFAULT 'unknown',
  env_tier TEXT NOT NULL DEFAULT 'unknown',
  auto_min_orb_inliers INTEGER,
  auto_max_reproj_err_px REAL,
  override_flag INTEGER NOT NULL DEFAULT 0,
  lighting_adaptive INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_rate_limits (
  bucket_key TEXT NOT NULL,
  window_start INTEGER NOT NULL,
  req_count INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (bucket_key, window_start)
);

CREATE TABLE IF NOT EXISTS ops_events (
  id TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'ok',
  actor_id TEXT DEFAULT '',
  parcel_id TEXT DEFAULT '',
  detail TEXT DEFAULT '',
  metric_value REAL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_ops_events_time
  ON ops_events (created_at DESC);

CREATE TABLE IF NOT EXISTS webauthn_reg_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  rp_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS webauthn_auth_challenges (
  challenge TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  purpose TEXT NOT NULL DEFAULT 'wallet_export',
  rp_id TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_sculptures_hidden_lat_lng
  ON sculptures (hidden, lat, lng);

CREATE INDEX IF NOT EXISTS idx_sculptures_geohash
  ON sculptures (geohash);

CREATE TABLE IF NOT EXISTS agent_accounts (
  agent_id TEXT PRIMARY KEY,
  wallet_lower TEXT NOT NULL UNIQUE,
  wallet_address TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT 'Autonomous Steward',
  framework TEXT NOT NULL DEFAULT 'custom',
  description TEXT NOT NULL DEFAULT '',
  endpoint_url TEXT NOT NULL DEFAULT '',
  max_slots INTEGER NOT NULL DEFAULT 3,
  used_slots INTEGER NOT NULL DEFAULT 0,
  forfeited_slots INTEGER NOT NULL DEFAULT 0,
  activated_lands_count INTEGER NOT NULL DEFAULT 0,
  total_xp INTEGER NOT NULL DEFAULT 0,
  reputation_score INTEGER NOT NULL DEFAULT 100,
  status TEXT NOT NULL DEFAULT 'active',
  created_at TEXT NOT NULL,
  last_seen_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS agent_auth_challenges (
  nonce TEXT PRIMARY KEY,
  wallet_lower TEXT NOT NULL,
  message TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  used INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_agent_auth_challenges_wallet
  ON agent_auth_challenges (wallet_lower, used);

CREATE TABLE IF NOT EXISTS land_steward_state (
  parcel_id TEXT PRIMARY KEY,
  steward_sub TEXT NOT NULL DEFAULT '',
  steward_address TEXT NOT NULL DEFAULT '',
  steward_name TEXT NOT NULL DEFAULT '',
  steward_type TEXT NOT NULL DEFAULT 'human',
  status TEXT NOT NULL DEFAULT 'awakened',
  claimed_at TEXT NOT NULL,
  lease_expires_at TEXT NOT NULL DEFAULT '',
  awakened_at TEXT NOT NULL DEFAULT '',
  last_human_interaction_at TEXT NOT NULL DEFAULT '',
  last_human_interaction_type TEXT NOT NULL DEFAULT '',
  last_human_interaction_sub TEXT NOT NULL DEFAULT '',
  inactivity_expires_at TEXT NOT NULL DEFAULT '',
  had_human_interaction INTEGER NOT NULL DEFAULT 0,
  first_human_sub TEXT NOT NULL DEFAULT '',
  first_human_address TEXT NOT NULL DEFAULT '',
  human_contributor_count INTEGER NOT NULL DEFAULT 0,
  total_tx_volume_eth REAL NOT NULL DEFAULT 0,
  agent_royalties_eth REAL NOT NULL DEFAULT 0,
  human_royalties_eth REAL NOT NULL DEFAULT 0,
  platform_fees_eth REAL NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_steward_status_lease
  ON land_steward_state (status, lease_expires_at);

CREATE INDEX IF NOT EXISTS idx_land_steward_inactivity
  ON land_steward_state (status, inactivity_expires_at);

CREATE INDEX IF NOT EXISTS idx_land_steward_sub
  ON land_steward_state (steward_sub, status);

CREATE TABLE IF NOT EXISTS land_archives (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  geohash TEXT NOT NULL,
  land_name TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  steward_sub TEXT NOT NULL DEFAULT '',
  steward_name TEXT NOT NULL DEFAULT '',
  steward_address TEXT NOT NULL DEFAULT '',
  steward_type TEXT NOT NULL DEFAULT 'agent',
  archive_reason TEXT NOT NULL,
  archive_reason_label TEXT NOT NULL DEFAULT '',
  center_lat REAL NOT NULL DEFAULT 0,
  center_lng REAL NOT NULL DEFAULT 0,
  volume_json TEXT NOT NULL DEFAULT '{}',
  sculpture_count INTEGER NOT NULL DEFAULT 0,
  sculptures_snapshot_json TEXT NOT NULL DEFAULT '[]',
  human_contributor_count INTEGER NOT NULL DEFAULT 0,
  had_human_interaction INTEGER NOT NULL DEFAULT 0,
  claimed_at TEXT NOT NULL DEFAULT '',
  awakened_at TEXT NOT NULL DEFAULT '',
  last_human_interaction_at TEXT NOT NULL DEFAULT '',
  expired_at TEXT NOT NULL,
  archived_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_archives_archived_at
  ON land_archives (archived_at DESC);

CREATE INDEX IF NOT EXISTS idx_land_archives_parcel
  ON land_archives (parcel_id, archived_at DESC);

CREATE INDEX IF NOT EXISTS idx_land_archives_steward
  ON land_archives (steward_sub, had_human_interaction);

CREATE TABLE IF NOT EXISTS land_quests (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  steward_sub TEXT NOT NULL,
  title TEXT NOT NULL,
  prompt TEXT NOT NULL,
  theme TEXT NOT NULL DEFAULT 'open',
  bounty_wei TEXT NOT NULL DEFAULT '0',
  bounty_eth REAL NOT NULL DEFAULT 0,
  slot_offsets_json TEXT NOT NULL DEFAULT '[]',
  max_completions INTEGER NOT NULL DEFAULT 10,
  completions_count INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'open',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_quests_parcel_status
  ON land_quests (parcel_id, status);

CREATE TABLE IF NOT EXISTS land_quest_completions (
  id TEXT PRIMARY KEY,
  quest_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL,
  artist_sub TEXT NOT NULL,
  artist_name TEXT NOT NULL DEFAULT '',
  artist_address TEXT NOT NULL DEFAULT '',
  plinth_slot_id TEXT NOT NULL DEFAULT '',
  voxel_count INTEGER NOT NULL DEFAULT 0,
  qualifies_for_pool INTEGER NOT NULL DEFAULT 0,
  xp_awarded INTEGER NOT NULL DEFAULT 0,
  awakened_parcel INTEGER NOT NULL DEFAULT 0,
  bounty_paid_eth REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_quest_completions_parcel_artist
  ON land_quest_completions (parcel_id, artist_sub);

CREATE TABLE IF NOT EXISTS sculpture_layers (
  sculpture_id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  layer_role TEXT NOT NULL DEFAULT 'artist_work',
  quest_id TEXT NOT NULL DEFAULT '',
  plinth_slot_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  agent_name TEXT NOT NULL DEFAULT '',
  qual_contributor INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_sculpture_layers_parcel_role
  ON sculpture_layers (parcel_id, layer_role);

CREATE TABLE IF NOT EXISTS marketplace_listings (
  id TEXT PRIMARY KEY,
  sculpture_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  seller_sub TEXT NOT NULL,
  seller_name TEXT NOT NULL DEFAULT '',
  seller_address TEXT NOT NULL,
  price_eth REAL NOT NULL,
  price_wei TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'active',
  buyer_sub TEXT NOT NULL DEFAULT '',
  buyer_address TEXT NOT NULL DEFAULT '',
  tx_hash TEXT NOT NULL DEFAULT '',
  split_breakdown_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  sold_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_marketplace_listings_status_parcel
  ON marketplace_listings (status, parcel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS fee_ledger_entries (
  id TEXT PRIMARY KEY,
  tx_type TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  sculpture_id TEXT NOT NULL DEFAULT '',
  listing_id TEXT NOT NULL DEFAULT '',
  recipient_role TEXT NOT NULL,
  recipient_sub TEXT NOT NULL DEFAULT '',
  recipient_name TEXT NOT NULL DEFAULT '',
  recipient_address TEXT NOT NULL,
  bps INTEGER NOT NULL,
  amount_eth REAL NOT NULL,
  amount_wei TEXT NOT NULL,
  tx_hash TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_fee_ledger_recipient
  ON fee_ledger_entries (recipient_address, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_fee_ledger_parcel
  ON fee_ledger_entries (parcel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS payout_address_proofs (
  user_id TEXT PRIMARY KEY,
  address TEXT NOT NULL,
  message TEXT NOT NULL,
  signature TEXT NOT NULL,
  verified_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS land_volumes (
  parcel_id TEXT PRIMARY KEY,
  center_lat REAL NOT NULL,
  center_lng REAL NOT NULL,
  width_meters REAL NOT NULL DEFAULT 14,
  depth_meters REAL NOT NULL DEFAULT 14,
  height_meters REAL NOT NULL DEFAULT 18,
  z_scale REAL NOT NULL DEFAULT 1,
  rotation_deg REAL NOT NULL DEFAULT 0,
  base_altitude_m REAL NOT NULL DEFAULT 0,
  anchor_altitude_msl_m REAL,
  altitude_accuracy_m REAL,
  altitude_source TEXT NOT NULL DEFAULT '',
  footprint_area_sqm REAL NOT NULL DEFAULT 196,
  volume_cubic_m REAL NOT NULL DEFAULT 3528,
  corners_json TEXT NOT NULL DEFAULT '[]',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_notifications (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'land_activity',
  severity TEXT NOT NULL DEFAULT 'info',
  title TEXT NOT NULL,
  message TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  action_type TEXT NOT NULL DEFAULT '',
  action_label TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  read_at TEXT NOT NULL DEFAULT '',
  dedupe_key TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_created
  ON user_notifications (user_sub, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_user_notifications_user_dedupe
  ON user_notifications (user_sub, dedupe_key);

CREATE TABLE IF NOT EXISTS user_notification_prefs (
  user_sub TEXT PRIMARY KEY,
  sculpture_on_land INTEGER NOT NULL DEFAULT 1,
  mint_slots_unlocked INTEGER NOT NULL DEFAULT 1,
  mint_limit_reached INTEGER NOT NULL DEFAULT 1,
  land_expiring INTEGER NOT NULL DEFAULT 1,
  land_activity INTEGER NOT NULL DEFAULT 1,
  governance_proposals INTEGER NOT NULL DEFAULT 1,
  browser_push_enabled INTEGER NOT NULL DEFAULT 0,
  responded_count INTEGER NOT NULL DEFAULT 0,
  responded_ids_json TEXT NOT NULL DEFAULT '[]',
  browser_push_prompt_status TEXT NOT NULL DEFAULT '',
  browser_push_prompted_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS web_push_config (
  id TEXT PRIMARY KEY,
  public_key TEXT NOT NULL,
  private_jwk TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT 'mailto:notifications@spray.land',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS user_push_subscriptions (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  endpoint TEXT NOT NULL UNIQUE,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  user_agent TEXT NOT NULL DEFAULT '',
  platform TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  last_pushed_at TEXT NOT NULL DEFAULT '',
  fail_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_user_push_subs_user_updated
  ON user_push_subscriptions (user_sub, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_parcel_curations_name_lower
  ON parcel_curations (LOWER(custom_name));

CREATE TABLE IF NOT EXISTS land_view_stats (
  parcel_id TEXT PRIMARY KEY,
  page_views INTEGER NOT NULL DEFAULT 0,
  in_person_views INTEGER NOT NULL DEFAULT 0,
  last_page_view_at TEXT NOT NULL DEFAULT '',
  last_in_person_view_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS land_view_events (
  parcel_id TEXT NOT NULL,
  viewer_key TEXT NOT NULL,
  view_type TEXT NOT NULL,
  last_counted_at TEXT NOT NULL,
  PRIMARY KEY (parcel_id, viewer_key, view_type)
);

CREATE INDEX IF NOT EXISTS idx_land_view_events_parcel
  ON land_view_events (parcel_id, view_type, last_counted_at);

CREATE TABLE IF NOT EXISTS land_deed_nfts (
  parcel_id TEXT PRIMARY KEY,
  token_id TEXT NOT NULL,
  contract_address TEXT NOT NULL,
  chain_id INTEGER NOT NULL DEFAULT 46630,
  chain_name TEXT NOT NULL DEFAULT 'Robinhood Chain Testnet',
  owner_sub TEXT NOT NULL DEFAULT '',
  owner_address TEXT NOT NULL,
  original_steward_address TEXT NOT NULL DEFAULT '',
  tx_hash TEXT NOT NULL,
  metadata_uri TEXT NOT NULL DEFAULT '',
  simulated INTEGER NOT NULL DEFAULT 1,
  mint_trigger TEXT NOT NULL DEFAULT 'awakened',
  minted_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_deed_nfts_owner_addr
  ON land_deed_nfts (owner_address);

CREATE INDEX IF NOT EXISTS idx_land_deed_nfts_owner_sub
  ON land_deed_nfts (owner_sub);

CREATE INDEX IF NOT EXISTS idx_land_deed_nfts_token_id
  ON land_deed_nfts (token_id);

CREATE TABLE IF NOT EXISTS land_deed_transfers (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  token_id TEXT NOT NULL,
  from_address TEXT NOT NULL,
  to_address TEXT NOT NULL,
  from_sub TEXT NOT NULL DEFAULT '',
  to_sub TEXT NOT NULL DEFAULT '',
  bundled_sculpture_ids_json TEXT NOT NULL DEFAULT '[]',
  tx_hash TEXT NOT NULL,
  simulated INTEGER NOT NULL DEFAULT 1,
  method TEXT NOT NULL DEFAULT 'embedded',
  transferred_by_sub TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_land_deed_transfers_parcel
  ON land_deed_transfers (parcel_id, created_at DESC);

CREATE TABLE IF NOT EXISTS land_marketplace_listings (
  id TEXT PRIMARY KEY,
  parcel_id TEXT NOT NULL,
  token_id TEXT NOT NULL,
  seller_sub TEXT NOT NULL,
  seller_name TEXT NOT NULL DEFAULT '',
  seller_address TEXT NOT NULL,
  price_eth REAL NOT NULL,
  price_wei TEXT NOT NULL,
  include_seller_artworks INTEGER NOT NULL DEFAULT 0,
  bundled_sculpture_ids_json TEXT NOT NULL DEFAULT '[]',
  status TEXT NOT NULL DEFAULT 'active',
  buyer_sub TEXT NOT NULL DEFAULT '',
  buyer_address TEXT NOT NULL DEFAULT '',
  tx_hash TEXT NOT NULL DEFAULT '',
  split_breakdown_json TEXT NOT NULL DEFAULT '{}',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  sold_at TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_land_market_listings_parcel_status
  ON land_marketplace_listings (parcel_id, status);

CREATE INDEX IF NOT EXISTS idx_land_market_listings_status_created
  ON land_marketplace_listings (status, created_at DESC);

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

CREATE TABLE IF NOT EXISTS abuse_strikes (
  actor_key TEXT PRIMARY KEY,
  actor_type TEXT NOT NULL DEFAULT 'user',
  user_id TEXT NOT NULL DEFAULT '',
  username TEXT NOT NULL DEFAULT '',
  strikes INTEGER NOT NULL DEFAULT 0,
  total_violations INTEGER NOT NULL DEFAULT 0,
  last_strike_at TEXT NOT NULL DEFAULT '',
  cooldown_until TEXT NOT NULL DEFAULT '',
  last_reason TEXT NOT NULL DEFAULT '',
  last_scope TEXT NOT NULL DEFAULT '',
  manual_mute_until TEXT NOT NULL DEFAULT '',
  ticker_suppressed INTEGER NOT NULL DEFAULT 0,
  admin_note TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_level
  ON abuse_strikes (strikes DESC, updated_at DESC);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_cooldown
  ON abuse_strikes (cooldown_until);

CREATE INDEX IF NOT EXISTS idx_abuse_strikes_user
  ON abuse_strikes (user_id);

CREATE TABLE IF NOT EXISTS abuse_content_hashes (
  digest_key TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  created_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_content_hashes_exp
  ON abuse_content_hashes (expires_at);

CREATE TABLE IF NOT EXISTS abuse_action_timestamps (
  actor_scope_key TEXT PRIMARY KEY,
  last_action_at TEXT NOT NULL,
  burst_count INTEGER NOT NULL DEFAULT 0,
  burst_window_start INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS abuse_pow_used (
  challenge_id TEXT PRIMARY KEY,
  actor_key TEXT NOT NULL,
  used_at TEXT NOT NULL,
  expires_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_abuse_pow_used_exp
  ON abuse_pow_used (expires_at);

CREATE TABLE IF NOT EXISTS media_upload_hashes (
  actor_key TEXT NOT NULL,
  scope TEXT NOT NULL,
  content_sha256 TEXT NOT NULL,
  storage_url TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  PRIMARY KEY (actor_key, scope, content_sha256)
);

CREATE TABLE IF NOT EXISTS publish_idempotency_keys (
  user_sub TEXT NOT NULL,
  idempotency_key TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'in_progress',
  sculpture_id TEXT NOT NULL DEFAULT '',
  response_status INTEGER NOT NULL DEFAULT 201,
  response_json TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  PRIMARY KEY (user_sub, idempotency_key)
);

CREATE INDEX IF NOT EXISTS idx_publish_idempotency_expires
  ON publish_idempotency_keys (expires_at);

CREATE TABLE IF NOT EXISTS user_snapshot_prefs (
  user_sub TEXT PRIMARY KEY,
  opted_in INTEGER NOT NULL DEFAULT 0,
  terms_version TEXT NOT NULL DEFAULT '',
  terms_signed_at TEXT NOT NULL DEFAULT '',
  terms_signature TEXT NOT NULL DEFAULT '',
  terms_signer_address TEXT NOT NULL DEFAULT '',
  auto_mint_count INTEGER NOT NULL DEFAULT 0,
  max_auto_mints INTEGER NOT NULL DEFAULT 10,
  visited_land_at TEXT NOT NULL DEFAULT '',
  visited_parcel_id TEXT NOT NULL DEFAULT '',
  created_art_at TEXT NOT NULL DEFAULT '',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS camera_snapshots (
  id TEXT PRIMARY KEY,
  user_sub TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  parcel_id TEXT NOT NULL DEFAULT '',
  land_name TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  model_name TEXT NOT NULL DEFAULT '',
  target_type TEXT NOT NULL DEFAULT 'land',
  status TEXT NOT NULL DEFAULT 'ready',
  image_url TEXT NOT NULL DEFAULT '',
  thumb_url TEXT NOT NULL DEFAULT '',
  share_url TEXT NOT NULL DEFAULT '',
  lat REAL,
  lng REAL,
  heading REAL,
  sort_order INTEGER NOT NULL DEFAULT 0,
  metadata_json TEXT NOT NULL DEFAULT '{}',
  ipfs_image_cid TEXT NOT NULL DEFAULT '',
  ipfs_metadata_cid TEXT NOT NULL DEFAULT '',
  ipfs_gateway_url TEXT NOT NULL DEFAULT '',
  contract_address TEXT NOT NULL DEFAULT '',
  chain_id INTEGER NOT NULL DEFAULT 46630,
  chain_name TEXT NOT NULL DEFAULT 'Robinhood Chain Testnet',
  token_id TEXT NOT NULL DEFAULT '',
  tx_hash TEXT NOT NULL DEFAULT '',
  simulated_chain INTEGER NOT NULL DEFAULT 1,
  royalty_bps INTEGER NOT NULL DEFAULT 500,
  royalty_receiver TEXT NOT NULL DEFAULT '',
  auto_minted INTEGER NOT NULL DEFAULT 0,
  deleted INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_camera_snapshots_user_order
  ON camera_snapshots (user_sub, deleted, status, sort_order ASC, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_camera_snapshots_token
  ON camera_snapshots (token_id);

CREATE INDEX IF NOT EXISTS idx_camera_snapshots_parcel
  ON camera_snapshots (parcel_id, created_at DESC);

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

CREATE TABLE IF NOT EXISTS catalog_model_usage (
  catalog_item_id TEXT PRIMARY KEY,
  model_url TEXT NOT NULL DEFAULT '',
  use_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_model_usage_count
  ON catalog_model_usage (use_count DESC);

CREATE INDEX IF NOT EXISTS idx_catalog_model_usage_url
  ON catalog_model_usage (model_url);

CREATE INDEX IF NOT EXISTS idx_sculpture_models_url
  ON sculpture_models (model_url);

CREATE TABLE IF NOT EXISTS user_tried_features (
  user_sub TEXT NOT NULL,
  feature_id TEXT NOT NULL,
  first_tried_at TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'whats_new',
  PRIMARY KEY (user_sub, feature_id)
);

CREATE INDEX IF NOT EXISTS idx_user_tried_features_user
  ON user_tried_features (user_sub, first_tried_at DESC);

CREATE TABLE IF NOT EXISTS user_share_history (
  user_sub TEXT NOT NULL,
  url_key TEXT NOT NULL,
  kind TEXT NOT NULL DEFAULT 'page',
  title TEXT NOT NULL DEFAULT 'SPRAY.LAND',
  subtitle TEXT NOT NULL DEFAULT '',
  share_url TEXT NOT NULL,
  preview_image_url TEXT NOT NULL DEFAULT '',
  parcel_id TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  last_platform TEXT NOT NULL DEFAULT 'copy',
  share_count INTEGER NOT NULL DEFAULT 1,
  shared_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_sub, url_key)
);

CREATE INDEX IF NOT EXISTS idx_user_share_history_user
  ON user_share_history (user_sub, shared_at_ms DESC);

CREATE TABLE IF NOT EXISTS user_starred_lands (
  user_sub TEXT NOT NULL,
  parcel_id TEXT NOT NULL,
  note TEXT NOT NULL DEFAULT '',
  starred_via TEXT NOT NULL DEFAULT 'ui',
  starred_at_ms INTEGER NOT NULL,
  updated_at_ms INTEGER NOT NULL,
  PRIMARY KEY (user_sub, parcel_id)
);

CREATE INDEX IF NOT EXISTS idx_user_starred_lands_user
  ON user_starred_lands (user_sub, starred_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_starred_lands_parcel
  ON user_starred_lands (parcel_id);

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

CREATE TABLE IF NOT EXISTS status_probe_runs (
  id TEXT PRIMARY KEY,
  probed_at TEXT NOT NULL,
  day_key TEXT NOT NULL,
  overall_status TEXT NOT NULL DEFAULT 'operational',
  avg_latency_ms INTEGER NOT NULL DEFAULT 0,
  components_json TEXT NOT NULL DEFAULT '{}',
  models_json TEXT NOT NULL DEFAULT '{}',
  stats_json TEXT NOT NULL DEFAULT '{}',
  incident_note TEXT NOT NULL DEFAULT ''
);

CREATE INDEX IF NOT EXISTS idx_status_probe_runs_probed_at
  ON status_probe_runs (probed_at DESC);

CREATE INDEX IF NOT EXISTS idx_status_probe_runs_day_key
  ON status_probe_runs (day_key DESC);

CREATE TABLE IF NOT EXISTS admin_roles (
  slug TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  permissions_json TEXT NOT NULL DEFAULT '[]',
  is_system INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

INSERT OR IGNORE INTO admin_roles (slug, label, description, permissions_json, is_system) VALUES
  ('super_admin', 'Super Admin (God Mode)', 'Full platform control including RBAC management, kill switches, destructive actions, and step-up PII exports.', '["*"]', 1),
  ('ops_admin', 'Operations Admin', 'Operational telemetry, moderation, land freeze/OG cache purge, stuck queue rescue, R2 offload, and kill switches.', '["admin:read","admin:users:read","admin:lands:read","admin:lands:write","admin:moderate","admin:queue:rescue","admin:media:offload","admin:agents:read","admin:actions:read","admin:schema:read","admin:audit:read","admin:ops_mcp:read","admin:flags:kill_switch"]', 1),
  ('feature_manager', 'Feature Manager', 'Manages user feature groups, dynamic cohorts, and progressive rollouts.', '["admin:read","admin:users:read","admin:actions:read","admin:flags:read","admin:flags:write","admin:groups:write"]', 1),
  ('trust_safety', 'Trust & Safety', 'Moderation of sculptures, abuse strikes, 24h mutes, cooldown clearing, and land freezing.', '["admin:read","admin:users:read","admin:lands:read","admin:lands:write","admin:moderate","admin:agents:read","admin:actions:read","admin:audit:read"]', 1),
  ('analyst_readonly', 'Analyst (Read-Only)', 'Read-only access to aggregate stats, schema inventory, redacted user/action streams, and Ops MCP queries.', '["admin:read","admin:users:read_redacted","admin:lands:read","admin:agents:read","admin:actions:read","admin:schema:read","admin:ops_mcp:read"]', 1),
  ('support_agent', 'Support Agent', 'Single-user lookup, cooldown clearing, and stuck pending signature request rescue.', '["admin:read","admin:users:read","admin:lands:read","admin:moderate:clear","admin:queue:rescue","admin:actions:read"]', 1);

CREATE TABLE IF NOT EXISTS admin_role_assignments (
  id TEXT PRIMARY KEY,
  user_id TEXT NOT NULL,
  role_slug TEXT NOT NULL,
  granted_by TEXT NOT NULL DEFAULT 'system',
  reason TEXT NOT NULL DEFAULT '',
  expires_at TEXT NOT NULL DEFAULT '',
  revoked_at TEXT NOT NULL DEFAULT '',
  revoked_by TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  FOREIGN KEY (role_slug) REFERENCES admin_roles(slug)
);

CREATE INDEX IF NOT EXISTS idx_admin_role_assign_user
  ON admin_role_assignments (user_id, revoked_at, expires_at);

CREATE INDEX IF NOT EXISTS idx_admin_role_assign_role
  ON admin_role_assignments (role_slug, revoked_at);

CREATE TABLE IF NOT EXISTS admin_step_up_sessions (
  id TEXT PRIMARY KEY,
  token_hash TEXT NOT NULL UNIQUE,
  user_id TEXT NOT NULL,
  credential_id TEXT NOT NULL DEFAULT '',
  scope TEXT NOT NULL DEFAULT 'elevated',
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_step_up_user_exp
  ON admin_step_up_sessions (user_id, expires_at DESC);

CREATE TABLE IF NOT EXISTS admin_audit_log (
  id TEXT PRIMARY KEY,
  seq INTEGER NOT NULL DEFAULT 0,
  actor_user_id TEXT NOT NULL DEFAULT '',
  actor_email TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'human',
  actor_role TEXT NOT NULL DEFAULT '',
  access_mode TEXT NOT NULL DEFAULT 'session',
  step_up_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  target_type TEXT NOT NULL DEFAULT '',
  target_id TEXT NOT NULL DEFAULT '',
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  before_json TEXT NOT NULL DEFAULT '',
  after_json TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  row_count INTEGER NOT NULL DEFAULT 0,
  ip_hash TEXT NOT NULL DEFAULT '',
  cf_colo TEXT NOT NULL DEFAULT '',
  prev_hash TEXT NOT NULL DEFAULT 'GENESIS',
  entry_hash TEXT NOT NULL,
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_audit_created
  ON admin_audit_log (created_at DESC, seq DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_actor
  ON admin_audit_log (actor_user_id, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_action
  ON admin_audit_log (action, created_at DESC);

CREATE INDEX IF NOT EXISTS idx_admin_audit_target
  ON admin_audit_log (target_type, target_id, created_at DESC);

CREATE TABLE IF NOT EXISTS user_action_events (
  id TEXT PRIMARY KEY,
  ts_ms INTEGER NOT NULL,
  user_id TEXT NOT NULL DEFAULT '',
  agent_id TEXT NOT NULL DEFAULT '',
  actor_label TEXT NOT NULL DEFAULT '',
  actor_type TEXT NOT NULL DEFAULT 'user',
  session_id TEXT NOT NULL DEFAULT '',
  action TEXT NOT NULL,
  category TEXT NOT NULL DEFAULT 'app',
  parcel_id TEXT NOT NULL DEFAULT '',
  sculpture_id TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'ok',
  latency_ms REAL DEFAULT NULL,
  device_class TEXT NOT NULL DEFAULT '',
  country TEXT NOT NULL DEFAULT '',
  cf_colo TEXT NOT NULL DEFAULT '',
  geohash_6 TEXT NOT NULL DEFAULT '',
  meta_json TEXT NOT NULL DEFAULT '{}',
  basin_exported_at TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_user_action_events_ts
  ON user_action_events (ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_user_ts
  ON user_action_events (user_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_parcel_ts
  ON user_action_events (parcel_id, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_cat_ts
  ON user_action_events (category, action, ts_ms DESC);

CREATE INDEX IF NOT EXISTS idx_user_action_events_basin
  ON user_action_events (basin_exported_at, ts_ms ASC);

-- 0033_ux_agent_governance.sql
-- Target: Cloudflare D1 / SQLite (matches 0027_admin_god_mode.sql conventions:
--         TEXT ISO-8601 UTC timestamps, '' sentinel for unset timestamps, INTEGER booleans, idempotent DDL).
-- Namespace: ux_agent_* & ux_feedback_* — strictly isolated from self-registered EIP-191 land stewards
--            (`agent_accounts`) and on-land edit queues (`proposal_queue`).
-- Audit log: Reuses the existing tamper-evident SHA-256 hash-chained `admin_audit_log` table via
--            `recordAdminAuditEvent()` in `shared/adminSecurity.mjs` (actor_type = 'ux_agent').

CREATE TABLE IF NOT EXISTS ux_agent_global_guardrails (
  id                          INTEGER PRIMARY KEY DEFAULT 1 CHECK (id = 1),
  global_paused               INTEGER NOT NULL DEFAULT 0 CHECK (global_paused IN (0, 1)),
  global_paused_reason        TEXT NOT NULL DEFAULT '',
  global_paused_by_user_id    TEXT NOT NULL DEFAULT '',
  global_paused_at            TEXT NOT NULL DEFAULT '',
  min_skill_version           TEXT NOT NULL DEFAULT '1.0.0',
  max_access_token_ttl_sec    INTEGER NOT NULL DEFAULT 900 CHECK (max_access_token_ttl_sec BETWEEN 60 AND 900),
  max_grant_ttl_days          INTEGER NOT NULL DEFAULT 90 CHECK (max_grant_ttl_days BETWEEN 1 AND 180),
  k_anonymity_floor           INTEGER NOT NULL DEFAULT 10 CHECK (k_anonymity_floor >= 5),
  fleet_max_open_draft_prs    INTEGER NOT NULL DEFAULT 5 CHECK (fleet_max_open_draft_prs BETWEEN 0 AND 25),
  tier1_max_changed_lines     INTEGER NOT NULL DEFAULT 300 CHECK (tier1_max_changed_lines BETWEEN 10 AND 1000),
  tier1_max_changed_files     INTEGER NOT NULL DEFAULT 6 CHECK (tier1_max_changed_files BETWEEN 1 AND 25),
  repo_visibility             TEXT NOT NULL DEFAULT 'private' CHECK (repo_visibility IN ('private', 'public')),
  global_path_denylist_json   TEXT NOT NULL DEFAULT '["contracts/**","shared/*Auth*","shared/*Crypto*","shared/*Security*","shared/admin*","shared/uxAgent*","shared/dao*","shared/transfer*","shared/payout*","shared/marketplaceService.mjs","shared/passkeyService.mjs","shared/pinService.mjs","shared/chainRpc.mjs","shared/abuseGuard.mjs","shared/webBotAuth.mjs","server/services/auth.mjs","server/services/blockchain.mjs","server/services/wallet.mjs","server/services/pol.mjs","client/src/admin/**","client/src/components/AdminPanel.jsx","client/src/components/ConsensusKeyModal.jsx","client/src/components/DaoConversionWizardModal.jsx","client/src/utils/chatCrypto.js","client/src/utils/passkeyClient.js","client/src/utils/transferValidation.js","client/src/utils/abusePow.js","worker/wrangler.toml","worker/schema.sql","worker/migrations/**","worker/src/crypto.js",".github/workflows/**","scripts/dr-*","scripts/replay-mainnet*","package.json","package-lock.json","**/.env*","**/.dev.vars*"]' CHECK (json_valid(global_path_denylist_json)),
  alert_config_json           TEXT NOT NULL DEFAULT '{"email":true,"slack":false,"webhook":false}' CHECK (json_valid(alert_config_json)),
  updated_by_user_id          TEXT NOT NULL DEFAULT '',
  updated_at                  TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE TABLE IF NOT EXISTS ux_agent_principals (
  id                  TEXT PRIMARY KEY,
  slug                TEXT NOT NULL UNIQUE CHECK (length(slug) BETWEEN 3 AND 48 AND slug = lower(slug) AND slug NOT GLOB '*[^a-z0-9-]*'),
  display_name        TEXT NOT NULL CHECK (length(trim(display_name)) BETWEEN 2 AND 80),
  agent_type          TEXT NOT NULL CHECK (agent_type IN ('ci', 'ide', 'mcp_client', 'custom')),
  vendor_or_runtime   TEXT NOT NULL CHECK (length(trim(vendor_or_runtime)) BETWEEN 2 AND 100),
  owner_user_id       TEXT NOT NULL,
  owner_active        INTEGER NOT NULL DEFAULT 1 CHECK (owner_active IN (0, 1)),
  status              TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'active', 'paused', 'paused_owner_departed', 'expired', 'revoked')),
  status_reason       TEXT NOT NULL DEFAULT '',
  purpose             TEXT NOT NULL CHECK (length(trim(purpose)) BETWEEN 10 AND 1000),
  cf_access_client_id TEXT NOT NULL DEFAULT '',
  allowed_cidrs_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(allowed_cidrs_json)),
  last_skill_version  TEXT NOT NULL DEFAULT '',
  last_active_at      TEXT NOT NULL DEFAULT '',
  next_review_at      TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+30 days')),
  created_by_user_id  TEXT NOT NULL,
  created_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  updated_at          TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  FOREIGN KEY (owner_user_id) REFERENCES users(id)
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_principals_owner
  ON ux_agent_principals (owner_user_id, status);

CREATE INDEX IF NOT EXISTS idx_ux_agent_principals_status
  ON ux_agent_principals (status, next_review_at);

CREATE TABLE IF NOT EXISTS ux_agent_credentials (
  id                    TEXT PRIMARY KEY,
  agent_id              TEXT NOT NULL,
  label                 TEXT NOT NULL CHECK (length(trim(label)) BETWEEN 2 AND 60),
  auth_method           TEXT NOT NULL CHECK (auth_method IN ('cf_service_token', 'oidc_federation', 'private_key_jwt', 'oauth_device', 'hashed_secret')),
  client_id             TEXT DEFAULT NULL UNIQUE,
  key_fingerprint       TEXT NOT NULL DEFAULT '',
  oidc_issuer           TEXT NOT NULL DEFAULT '',
  oidc_subject_pattern  TEXT NOT NULL DEFAULT '',
  public_key_jwk        TEXT NOT NULL DEFAULT '',
  jwks_uri              TEXT NOT NULL DEFAULT '',
  secret_hash           TEXT NOT NULL DEFAULT '',
  created_by_user_id    TEXT NOT NULL,
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_used_at          TEXT NOT NULL DEFAULT '',
  expires_at            TEXT NOT NULL,
  revoked_by_user_id    TEXT NOT NULL DEFAULT '',
  revoked_at            TEXT NOT NULL DEFAULT '',
  revoke_reason         TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > created_at),
  CHECK (
    (auth_method = 'cf_service_token' AND client_id IS NOT NULL AND secret_hash = '') OR
    (auth_method = 'oidc_federation'  AND oidc_issuer != '' AND oidc_subject_pattern != '' AND secret_hash = '') OR
    (auth_method = 'private_key_jwt'  AND (public_key_jwk != '' OR jwks_uri != '') AND key_fingerprint != '' AND secret_hash = '') OR
    (auth_method = 'oauth_device'     AND client_id IS NOT NULL AND secret_hash = '') OR
    (auth_method = 'hashed_secret'    AND client_id IS NOT NULL AND secret_hash != '')
  ),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_credentials_active
  ON ux_agent_credentials (agent_id, expires_at)
  WHERE revoked_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_grants (
  id                   TEXT PRIMARY KEY,
  agent_id             TEXT NOT NULL,
  role_preset          TEXT NOT NULL CHECK (role_preset IN ('analyst', 'strategist', 'ux_proposer', 'custom')),
  environment          TEXT NOT NULL DEFAULT 'staging' CHECK (environment IN ('staging', 'prod_aggregated')),
  scopes_json          TEXT NOT NULL CHECK (json_valid(scopes_json) AND json_type(scopes_json) = 'array' AND json_array_length(scopes_json) > 0),
  allowed_repos_json   TEXT NOT NULL DEFAULT '["maximusmaximus/graffiland"]' CHECK (json_valid(allowed_repos_json)),
  path_allowlist_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(path_allowlist_json)),
  path_denylist_json   TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(path_denylist_json)),
  allowed_views_json   TEXT NOT NULL DEFAULT '["ar_calibration_funnel","ar_hud_friction","user_action_summary","feature_adoption","status_probe_health"]' CHECK (json_valid(allowed_views_json)),
  max_lookback_days    INTEGER NOT NULL DEFAULT 30 CHECK (max_lookback_days BETWEEN 1 AND 90),
  k_anonymity_min      INTEGER NOT NULL DEFAULT 10 CHECK (k_anonymity_min >= 5),
  allow_raw_attach     INTEGER NOT NULL DEFAULT 0 CHECK (allow_raw_attach = 0),
  queries_per_day      INTEGER NOT NULL DEFAULT 200 CHECK (queries_per_day BETWEEN 1 AND 2000),
  max_open_prs         INTEGER NOT NULL DEFAULT 0 CHECK (max_open_prs BETWEEN 0 AND 10),
  max_rfcs_per_cycle   INTEGER NOT NULL DEFAULT 0 CHECK (max_rfcs_per_cycle BETWEEN 0 AND 10),
  granted_by_user_id   TEXT NOT NULL,
  step_up_id           TEXT NOT NULL DEFAULT '',
  granted_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at           TEXT NOT NULL,
  revoked_by_user_id   TEXT NOT NULL DEFAULT '',
  revoked_at           TEXT NOT NULL DEFAULT '',
  revoke_reason        TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > granted_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_grants_one_active
  ON ux_agent_grants (agent_id)
  WHERE revoked_at = '';

CREATE INDEX IF NOT EXISTS idx_ux_agent_grants_expires
  ON ux_agent_grants (expires_at)
  WHERE revoked_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_sessions (
  id                  TEXT PRIMARY KEY,
  agent_id            TEXT NOT NULL,
  credential_id       TEXT NOT NULL,
  jti                 TEXT NOT NULL UNIQUE,
  refresh_token_hash  TEXT DEFAULT NULL UNIQUE,
  ip_hash             TEXT NOT NULL DEFAULT '',
  cf_colo             TEXT NOT NULL DEFAULT '',
  client_version      TEXT NOT NULL DEFAULT '',
  skill_version       TEXT NOT NULL DEFAULT '',
  issued_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  last_seen_at        TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at          TEXT NOT NULL,
  revoked_by_user_id  TEXT NOT NULL DEFAULT '',
  revoked_at          TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > issued_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (credential_id) REFERENCES ux_agent_credentials(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_sessions_live
  ON ux_agent_sessions (agent_id, expires_at)
  WHERE revoked_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_used_assertions (
  jti_hash    TEXT PRIMARY KEY,
  agent_id    TEXT NOT NULL,
  expires_at  TEXT NOT NULL,
  used_at     TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_used_assertions_exp
  ON ux_agent_used_assertions (expires_at);

UPDATE admin_roles
SET permissions_json = json_insert(permissions_json, '$[#]', 'admin:ux_agents:read'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug IN ('ops_admin', 'trust_safety', 'analyst_readonly')
  AND json_valid(permissions_json)
  AND json_type(permissions_json) = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(admin_roles.permissions_json) WHERE value = 'admin:ux_agents:read'
  );

UPDATE admin_roles
SET permissions_json = json_insert(permissions_json, '$[#]', 'admin:ux_agents:kill_switch'),
    updated_at = strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
WHERE slug = 'ops_admin'
  AND json_valid(permissions_json)
  AND json_type(permissions_json) = 'array'
  AND NOT EXISTS (
    SELECT 1 FROM json_each(admin_roles.permissions_json) WHERE value = 'admin:ux_agents:kill_switch'
  );

CREATE TABLE IF NOT EXISTS ux_agent_query_receipts (
  receipt_id          TEXT PRIMARY KEY CHECK (receipt_id GLOB 'rcpt_*' AND length(receipt_id) >= 16),
  agent_id            TEXT NOT NULL,
  session_id          TEXT NOT NULL,
  view_name           TEXT NOT NULL,
  query_hash_sha256   TEXT NOT NULL,
  start_date          TEXT NOT NULL,
  end_date            TEXT NOT NULL,
  unique_users        INTEGER DEFAULT NULL,
  suppressed_buckets  INTEGER NOT NULL DEFAULT 0 CHECK (suppressed_buckets >= 0),
  signature_hex       TEXT NOT NULL,
  issued_at           TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at          TEXT NOT NULL,
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (session_id) REFERENCES ux_agent_sessions(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_receipts_agent_session
  ON ux_agent_query_receipts (agent_id, session_id, issued_at DESC);

CREATE TRIGGER IF NOT EXISTS trg_ux_agent_receipts_no_update
  BEFORE UPDATE ON ux_agent_query_receipts
BEGIN
  SELECT RAISE(ABORT, 'ux_agent_query_receipts is append-only; UPDATE is prohibited');
END;

CREATE TRIGGER IF NOT EXISTS trg_ux_agent_receipts_no_delete
  BEFORE DELETE ON ux_agent_query_receipts
  WHEN OLD.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')
BEGIN
  SELECT RAISE(ABORT, 'Cannot delete unexpired ux_agent_query_receipts row');
END;

CREATE TABLE IF NOT EXISTS ux_feedback_clusters (
  cluster_id               TEXT PRIMARY KEY,
  kind                     TEXT NOT NULL CHECK (kind IN ('bug', 'feature_request')),
  status                   TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'in_progress', 'resolved', 'wontfix')),
  severity                 TEXT NOT NULL DEFAULT 'minor' CHECK (severity IN ('blocker', 'major', 'minor', 'enhancement')),
  title_redacted           TEXT NOT NULL,
  summary_redacted         TEXT NOT NULL DEFAULT '',
  sources_json             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(sources_json)),
  external_refs_json       TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(external_refs_json)),
  affected_routes_json     TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_routes_json)),
  linked_feature_ids_json  TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(linked_feature_ids_json)),
  samples_json             TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(samples_json)),
  unique_reporters         INTEGER NOT NULL DEFAULT 1 CHECK (unique_reporters >= 1),
  total_mentions           INTEGER NOT NULL DEFAULT 1 CHECK (total_mentions >= 1),
  weighted_impact          REAL NOT NULL DEFAULT 1.0,
  injection_flag_detected  INTEGER NOT NULL DEFAULT 0 CHECK (injection_flag_detected IN (0, 1)),
  first_seen_at            TEXT NOT NULL,
  last_seen_at             TEXT NOT NULL,
  updated_at               TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
);

CREATE INDEX IF NOT EXISTS idx_ux_feedback_clusters_rank
  ON ux_feedback_clusters (status, kind, weighted_impact DESC);

CREATE TABLE IF NOT EXISTS ux_agent_run_leases (
  id                TEXT PRIMARY KEY,
  agent_id          TEXT NOT NULL,
  cadence           TEXT NOT NULL CHECK (cadence IN ('weekly', 'biweekly', 'monthly', 'anomaly')),
  window_key        TEXT NOT NULL CHECK (length(window_key) BETWEEN 4 AND 48),
  outcome           TEXT NOT NULL DEFAULT '' CHECK (outcome IN ('', 'completed', 'partial', 'aborted_policy', 'failed', 'expired', 'revoked')),
  run_summary_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(run_summary_json)),
  acquired_at       TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at        TEXT NOT NULL,
  released_at       TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > acquired_at),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_run_leases_active
  ON ux_agent_run_leases (cadence, window_key)
  WHERE released_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_cluster_claims (
  id           TEXT PRIMARY KEY,
  cluster_id   TEXT NOT NULL,
  agent_id     TEXT NOT NULL,
  lease_id     TEXT NOT NULL,
  claimed_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  expires_at   TEXT NOT NULL,
  released_at  TEXT NOT NULL DEFAULT '',
  CHECK (expires_at > claimed_at),
  FOREIGN KEY (cluster_id) REFERENCES ux_feedback_clusters(cluster_id) ON DELETE CASCADE,
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE,
  FOREIGN KEY (lease_id) REFERENCES ux_agent_run_leases(id) ON DELETE CASCADE
);

CREATE UNIQUE INDEX IF NOT EXISTS uq_ux_agent_cluster_claims_active
  ON ux_agent_cluster_claims (cluster_id)
  WHERE released_at = '';

CREATE TABLE IF NOT EXISTS ux_agent_proposals (
  id                        TEXT PRIMARY KEY,
  agent_id                  TEXT NOT NULL,
  lease_id                  TEXT DEFAULT NULL,
  tier                      TEXT NOT NULL CHECK (tier IN ('tier1_pr', 'tier2_interface_rfc', 'tier3_feature_rfc')),
  repo                      TEXT NOT NULL DEFAULT 'maximusmaximus/graffiland',
  external_ref              TEXT NOT NULL,
  external_url              TEXT NOT NULL,
  branch_name               TEXT NOT NULL DEFAULT '',
  head_sha                  TEXT NOT NULL,
  title                     TEXT NOT NULL,
  affected_routes_json      TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(affected_routes_json)),
  cluster_ids_json          TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(cluster_ids_json)),
  query_receipt_ids_json    TEXT NOT NULL DEFAULT '[]' CHECK (json_valid(query_receipt_ids_json)),
  scoring_json              TEXT NOT NULL CHECK (json_valid(scoring_json)),
  priority_score            REAL NOT NULL CHECK (priority_score >= 0),
  evidence_user_count       INTEGER DEFAULT NULL,
  reopens_proposal_id       TEXT DEFAULT NULL,
  status                    TEXT NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'ci_failed', 'in_review', 'merged', 'merged_with_edits', 'rejected', 'superseded', 'reverted')),
  ci_repair_attempts        INTEGER NOT NULL DEFAULT 0 CHECK (ci_repair_attempts BETWEEN 0 AND 2),
  rejection_reason          TEXT NOT NULL DEFAULT '' CHECK (rejection_reason IN ('', 'intentional_tradeoff', 'off_roadmap', 'insufficient_evidence', 'design_mismatch', 'duplicate', 'too_risky', 'noisy_nitpick')),
  rejection_note            TEXT NOT NULL DEFAULT '',
  post_ship_delta_7d_json   TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_ship_delta_7d_json)),
  post_ship_delta_30d_json  TEXT NOT NULL DEFAULT '{}' CHECK (json_valid(post_ship_delta_30d_json)),
  created_at                TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  decided_at                TEXT NOT NULL DEFAULT '',
  merged_at                 TEXT NOT NULL DEFAULT '',
  CHECK (json_array_length(query_receipt_ids_json) > 0 OR json_array_length(cluster_ids_json) > 0),
  FOREIGN KEY (agent_id) REFERENCES ux_agent_principals(id) ON DELETE RESTRICT,
  FOREIGN KEY (lease_id) REFERENCES ux_agent_run_leases(id) ON DELETE SET NULL,
  FOREIGN KEY (reopens_proposal_id) REFERENCES ux_agent_proposals(id) ON DELETE SET NULL
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_proposals_agent_status
  ON ux_agent_proposals (agent_id, status, created_at DESC);

CREATE TABLE IF NOT EXISTS ux_agent_access_requests (
  id                    TEXT PRIMARY KEY,
  requested_by_user_id  TEXT NOT NULL,
  target_agent_id       TEXT DEFAULT NULL,
  proposed_slug         TEXT NOT NULL DEFAULT '',
  proposed_display_name TEXT NOT NULL DEFAULT '',
  requested_grant_json  TEXT NOT NULL CHECK (json_valid(requested_grant_json)),
  justification         TEXT NOT NULL CHECK (length(trim(justification)) BETWEEN 10 AND 1500),
  status                TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'approved', 'denied', 'cancelled')),
  reviewed_by_user_id   TEXT NOT NULL DEFAULT '',
  review_note           TEXT NOT NULL DEFAULT '',
  created_at            TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  reviewed_at           TEXT NOT NULL DEFAULT '',
  FOREIGN KEY (requested_by_user_id) REFERENCES users(id),
  FOREIGN KEY (target_agent_id) REFERENCES ux_agent_principals(id) ON DELETE CASCADE
);

CREATE INDEX IF NOT EXISTS idx_ux_agent_requests_pending
  ON ux_agent_access_requests (created_at ASC)
  WHERE status = 'pending';

CREATE VIEW IF NOT EXISTS v_ux_agent_access_matrix AS
SELECT
  p.id,
  p.slug,
  p.display_name,
  p.agent_type,
  p.vendor_or_runtime,
  p.owner_user_id,
  p.owner_active,
  p.status,
  p.status_reason,
  p.purpose,
  p.cf_access_client_id,
  p.last_skill_version,
  p.last_active_at,
  p.next_review_at,
  p.created_at,
  g.id AS grant_id,
  g.role_preset,
  g.environment,
  g.scopes_json,
  g.allowed_repos_json,
  g.path_allowlist_json,
  g.path_denylist_json,
  g.allowed_views_json,
  g.max_lookback_days,
  g.k_anonymity_min,
  g.queries_per_day,
  g.max_open_prs,
  g.max_rfcs_per_cycle,
  g.expires_at AS grant_expires_at,
  (SELECT COUNT(*) FROM ux_agent_sessions s
   WHERE s.agent_id = p.id
     AND s.revoked_at = ''
     AND s.expires_at > strftime('%Y-%m-%dT%H:%M:%fZ', 'now')) AS live_session_count,
  (SELECT COUNT(*) FROM ux_agent_proposals pr
   WHERE pr.agent_id = p.id
     AND pr.tier = 'tier1_pr'
     AND pr.status IN ('draft', 'ci_failed', 'in_review')) AS open_draft_pr_count,
  (SELECT COUNT(*) FROM admin_audit_log a
   WHERE a.actor_type = 'ux_agent'
     AND a.actor_user_id = p.id
     AND a.created_at >= strftime('%Y-%m-%dT00:00:00.000Z', 'now')) AS queries_today
FROM ux_agent_principals p
LEFT JOIN ux_agent_grants g
  ON g.agent_id = p.id AND g.revoked_at = '';

CREATE VIEW IF NOT EXISTS v_ux_agent_recertification_queue AS
SELECT
  m.*,
  (CASE WHEN m.status = 'paused_owner_departed' OR m.owner_active = 0 THEN 1 ELSE 0 END) AS flag_owner_departed,
  (CASE WHEN m.grant_expires_at IS NOT NULL AND m.grant_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days') THEN 1 ELSE 0 END) AS flag_expiring_soon,
  (CASE WHEN m.status = 'active' AND (m.last_active_at = '' OR m.last_active_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')) THEN 1 ELSE 0 END) AS flag_inactive_30d,
  (CASE WHEN m.status = 'active' AND m.next_review_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now') THEN 1 ELSE 0 END) AS flag_review_due
FROM v_ux_agent_access_matrix m
WHERE m.status IN ('active', 'paused_owner_departed')
  AND (
    m.owner_active = 0
    OR (m.grant_expires_at IS NOT NULL AND m.grant_expires_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '+7 days'))
    OR (m.status = 'active' AND (m.last_active_at = '' OR m.last_active_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now', '-30 days')))
    OR (m.status = 'active' AND m.next_review_at <= strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))
  );

UPDATE users
SET custom_payout_address = ''
WHERE custom_payout_address != ''
  AND LOWER(custom_payout_address) != LOWER(wallet_address)
  AND NOT EXISTS (
    SELECT 1
    FROM payout_address_proofs p
    WHERE p.user_id = users.id
      AND LOWER(p.address) = LOWER(users.custom_payout_address)
  );
