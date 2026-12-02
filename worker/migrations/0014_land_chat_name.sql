-- Add optional per-land custom chat name (blank defaults to "<Land Name> Chat").
ALTER TABLE land_settings ADD COLUMN chat_name TEXT NOT NULL DEFAULT '';
