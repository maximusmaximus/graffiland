-- Idempotency keys for art publishing so dropped-connection retries replay the already-minted receipt instead of double-minting or failing.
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
