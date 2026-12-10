-- Additive Mainnet genesis receipts table (idempotent for repeatable D1 execution).
-- Uses migration number 0031 to avoid colliding with concurrent PR #379 (0030).
-- Companion ALTER TABLE provenance columns (`testnet_chain_id`, `testnet_contract_address`,
-- `testnet_token_id`, `testnet_tx_hash`) on `sculptures`, `land_deed_nfts`, and `camera_snapshots`
-- are applied idempotently via `run_d1_alter_cmd` in `.github/workflows/cd-canary.yml` and `server/db.mjs`.

CREATE TABLE IF NOT EXISTS mainnet_genesis_receipts (
  id TEXT PRIMARY KEY,
  asset_type TEXT NOT NULL,
  asset_id TEXT NOT NULL,
  parcel_id TEXT NOT NULL DEFAULT '',
  recipient_address TEXT NOT NULL DEFAULT '',
  testnet_chain_id INTEGER NOT NULL DEFAULT 46630,
  testnet_contract_address TEXT NOT NULL DEFAULT '',
  testnet_token_id TEXT NOT NULL DEFAULT '',
  testnet_tx_hash TEXT NOT NULL DEFAULT '',
  mainnet_chain_id INTEGER NOT NULL DEFAULT 4663,
  mainnet_contract_address TEXT NOT NULL DEFAULT '',
  mainnet_token_id TEXT NOT NULL DEFAULT '',
  mainnet_tx_hash TEXT NOT NULL DEFAULT '',
  mainnet_block_number INTEGER NOT NULL DEFAULT 0,
  snapshot_tag TEXT NOT NULL DEFAULT '',
  migrated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_mainnet_genesis_receipts_recipient
  ON mainnet_genesis_receipts (LOWER(recipient_address));

CREATE INDEX IF NOT EXISTS idx_mainnet_genesis_receipts_parcel
  ON mainnet_genesis_receipts (parcel_id);

CREATE INDEX IF NOT EXISTS idx_mainnet_genesis_receipts_type
  ON mainnet_genesis_receipts (asset_type, snapshot_tag);
