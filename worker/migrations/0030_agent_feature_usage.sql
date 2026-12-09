-- 0030: Track per-agent MCP tool usage for dynamic 0-100 AI Agent Feature Ratings.
-- Distinct (pairing_code, agent_name) pairs receive distinct non-reversible SHA-256 `agent_key`
-- values so users with multiple pairing codes have each agent scored independently without
-- exposing raw `GLP-...` pairing codes publicly.
CREATE TABLE IF NOT EXISTS agent_feature_usage (
  owner_sub TEXT NOT NULL,
  agent_key TEXT NOT NULL,
  pairing_code TEXT NOT NULL DEFAULT '',
  agent_name TEXT NOT NULL DEFAULT '',
  agent_address TEXT NOT NULL DEFAULT '',
  tool_name TEXT NOT NULL,
  tool_version INTEGER NOT NULL DEFAULT 1,
  call_count INTEGER NOT NULL DEFAULT 1,
  first_used_at TEXT NOT NULL,
  last_used_at TEXT NOT NULL,
  PRIMARY KEY (owner_sub, agent_key, tool_name)
);

CREATE INDEX IF NOT EXISTS idx_agent_feature_usage_owner
  ON agent_feature_usage (owner_sub, last_used_at DESC);
