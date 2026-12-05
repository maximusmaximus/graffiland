-- Track per-model usage counts across all 3D catalog repositories and user-created models.
CREATE TABLE IF NOT EXISTS catalog_model_usage (
  catalog_item_id TEXT PRIMARY KEY,
  model_url TEXT NOT NULL DEFAULT '',
  use_count INTEGER NOT NULL DEFAULT 0,
  updated_at TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_catalog_model_usage_count
  ON catalog_model_usage (use_count DESC);

CREATE INDEX IF NOT EXISTS idx_catalog_model_usage_url
  ON catalog_model_usage (model_url);

CREATE INDEX IF NOT EXISTS idx_sculpture_models_url
  ON sculpture_models (model_url);
