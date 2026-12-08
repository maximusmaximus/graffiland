-- Additive table storing periodic scheduled health, model CDN & aggregate stat probes
-- for the public SPRAY.LAND Status Portal (/status/*) and MCP status tools.
-- Automatically pruned to 90 days by the Worker scheduled cron handler.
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
  ON status_probe_runs(probed_at DESC);

CREATE INDEX IF NOT EXISTS idx_status_probe_runs_day_key
  ON status_probe_runs(day_key DESC);
