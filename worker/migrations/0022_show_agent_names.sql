-- Add per-user privacy toggle for showing paired AI agent names in public activities
-- (default 0 = hidden; displays primary human account holder's @username with an AI badge).
-- Also persist optional agent_name on sculpture_layers for O(1) paired-agent attribution.
ALTER TABLE users ADD COLUMN show_agent_names INTEGER NOT NULL DEFAULT 0;
ALTER TABLE sculpture_layers ADD COLUMN agent_name TEXT NOT NULL DEFAULT '';
