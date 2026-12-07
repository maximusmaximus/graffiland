-- Prevent duplicate visible sculptures sharing the same non-empty on-chain transaction hash.
-- Idempotent partial unique index (hidden/removed sculptures are excluded so soft-delete history stays intact).
CREATE UNIQUE INDEX IF NOT EXISTS idx_sculptures_unique_active_tx_hash
  ON sculptures(LOWER(tx_hash))
  WHERE hidden = 0 AND tx_hash != '';
