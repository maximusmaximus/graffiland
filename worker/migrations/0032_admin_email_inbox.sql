-- Admin Email Inbox for @spray.land via Cloudflare Email Routing + Email Sending.
-- Uses migration number 0032 to avoid colliding with PR #379 (0030) and PR #383 (0031).

CREATE TABLE IF NOT EXISTS admin_email_messages (
  id TEXT PRIMARY KEY,
  thread_id TEXT NOT NULL,
  mailbox TEXT NOT NULL,
  direction TEXT NOT NULL DEFAULT 'inbound',
  from_address TEXT NOT NULL,
  from_name TEXT NOT NULL DEFAULT '',
  to_address TEXT NOT NULL,
  reply_to TEXT NOT NULL DEFAULT '',
  cc TEXT NOT NULL DEFAULT '',
  subject TEXT NOT NULL DEFAULT '(no subject)',
  subject_norm TEXT NOT NULL DEFAULT '',
  snippet TEXT NOT NULL DEFAULT '',
  body_text TEXT NOT NULL DEFAULT '',
  body_html TEXT NOT NULL DEFAULT '',
  message_id TEXT NOT NULL DEFAULT '',
  in_reply_to TEXT NOT NULL DEFAULT '',
  references_header TEXT NOT NULL DEFAULT '',
  attachments_json TEXT NOT NULL DEFAULT '[]',
  raw_r2_key TEXT NOT NULL DEFAULT '',
  raw_size_bytes INTEGER NOT NULL DEFAULT 0,
  is_read INTEGER NOT NULL DEFAULT 0,
  is_archived INTEGER NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'received',
  sent_by_admin TEXT NOT NULL DEFAULT '',
  forwarded_to TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  created_at_ms INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_admin_email_mailbox_ts
  ON admin_email_messages (mailbox, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_admin_email_thread_ts
  ON admin_email_messages (thread_id, created_at_ms ASC);

CREATE INDEX IF NOT EXISTS idx_admin_email_msgid
  ON admin_email_messages (mailbox, message_id);

CREATE INDEX IF NOT EXISTS idx_admin_email_subj
  ON admin_email_messages (mailbox, subject_norm, created_at_ms DESC);

CREATE INDEX IF NOT EXISTS idx_admin_email_unread
  ON admin_email_messages (mailbox, direction, is_read, is_archived);
