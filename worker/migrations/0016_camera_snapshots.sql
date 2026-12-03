-- 0016_camera_snapshots.sql: Camera Snapshot Mode preferences, public-ledger terms opt-in,
-- per-account 10-screenshot auto-mint tracking, and separate Camera Snapshots NFT collection records
-- (strictly additive & idempotent for zero-downtime canary deploys).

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
