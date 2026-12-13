-- Zero-knowledge cross-device encrypted Land Chat key backup vault.
-- Stores ONLY client-side AES-256-GCM ciphertext (wrapped via WebAuthn Passkey PRF
-- or user Recovery PIN PBKDF2-SHA256); the server never sees PINs, private keys, or K_room.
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
